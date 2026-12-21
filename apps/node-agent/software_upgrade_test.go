package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
    "time"
)

func installFakeDocker(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	logPath := filepath.Join(dir, "docker.log")
	script := `#!/bin/sh
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  pull)
    [ "${FAIL_PULL:-0}" = "1" ] && exit 1
    exit 0
    ;;
  inspect)
    if [ "${RECOVER_HEALTH:-0}" = "1" ]; then
      health=unhealthy
      if [ -f "$DOCKER_LOG.first-inspect" ]; then health=healthy; else touch "$DOCKER_LOG.first-inspect"; fi
      printf '[{"Config":{"Image":"new:1","Env":["VERSION=1.21.11"]},"State":{"Running":true,"Health":{"Status":"%s"}}}]\n' "$health"
      exit 0
    fi
    if [ "${OMIT_VERSION:-0}" = "1" ]; then
      if [ "${UNHEALTHY:-0}" = "1" ]; then
        echo '[{"Config":{"Image":"new:1","Env":["TOKEN=existing-secret","MODE=production","APP_ENV=production"]},"State":{"Running":true,"Health":{"Status":"unhealthy"}}}]'
      else
        echo '[{"Config":{"Image":"new:1","Env":["TOKEN=existing-secret","MODE=production","APP_ENV=production"]},"State":{"Running":true}}]'
      fi
    else
      if [ "${UNHEALTHY:-0}" = "1" ]; then
        echo '[{"Config":{"Image":"new:1","Env":["TOKEN=existing-secret","MODE=production","APP_ENV=production","VERSION=1.21.11"]},"State":{"Running":true,"Health":{"Status":"unhealthy"}}}]'
      else
        echo '[{"Config":{"Image":"new:1","Env":["TOKEN=existing-secret","MODE=production","APP_ENV=production","VERSION=1.21.11"]},"State":{"Running":true}}]'
      fi
    fi
    exit 0
    ;;
  logs)
    echo "Starting Minecraft server version 1.21.11"
    exit 0
    ;;
  exec)
    case "$*" in
      *"node --version"*) echo "v22.15.1" ;;
      *"python --version"*) echo "Python 3.12.4" ;;
      *"php --version"*) echo "PHP 8.3.15 (cli)" ;;
      *"go version"*) echo "go version go1.23.4 linux/amd64" ;;
      *"java -version"*) echo 'openjdk version "21.0.5" 2025-01-21' ;;
      *"mongod --version"*) echo "db version v8.0.4" ;;
      *"dotnet --version"*) echo "8.0.4" ;;
      *) echo "unsupported fake runtime" >&2; exit 1 ;;
    esac
    exit 0
    ;;
  run)
    [ "${FAIL_RUN:-0}" = "1" ] && exit 1
    echo "new-container-id"
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
`
	dockerPath := filepath.Join(dir, "docker")
	if err := os.WriteFile(dockerPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("DOCKER_LOG", logPath)
	return logPath
}

func runUpgradeRequest(t *testing.T, server *AgentServer) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"dockerImage": "new:1", "cpuPercent": 50, "ramMb": 512,
		"diskGb": 5, "startupCommand": []string{}, "env": map[string]string{},
	})
	if err != nil { t.Fatal(err) }
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/upgrade", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	return rec
}

func TestSoftwareUpgradePullsAndVerifiesReplacement(t *testing.T) {
	logPath := installFakeDocker(t)
	dataDir := t.TempDir()
	server := NewAgentServer(&Config{DataDir: dataDir, AgentToken: "test-token", NodeID: "node-test"})
	rec := runUpgradeRequest(t, server)
	if rec.Code != http.StatusOK { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	var result map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil { t.Fatal(err) }
	if result["status"] != "online" || result["installedImage"] != "new:1" || result["running"] != true {
		t.Fatalf("unexpected upgrade response: %#v", result)
	}
	log, err := os.ReadFile(logPath)
	if err != nil { t.Fatal(err) }
	commands := string(log)
	if !strings.Contains(commands, "pull new:1") || !strings.Contains(commands, "stop --time 30 nimbus-svc-test") || !strings.Contains(commands, "rename nimbus-svc-test nimbus-prev-") {
		t.Fatalf("expected pull, stop, and rename sequence; commands: %s", commands)
	}
	if !strings.Contains(commands, "-e TOKEN=existing-secret") || !strings.Contains(commands, "-e MODE=production") {
		t.Fatalf("upgrade must preserve existing container environment variables; commands: %s", commands)
	}
	previousName, ok := result["previousContainerName"].(string)
	if !ok || !strings.HasPrefix(previousName, "nimbus-prev-svc-test-") { t.Fatalf("expected previous container reference in response: %#v", result) }
	if strings.Contains(commands, "rm "+previousName) { t.Fatalf("previous container must remain until API commit; commands: %s", commands) }
	expectedMount := "-v " + filepath.Join(dataDir, "services", "svc-test") + ":/data"
	if !strings.Contains(commands, expectedMount) {
		t.Fatalf("expected existing service data directory to be reused; commands: %s", commands)
	}
}

func TestSoftwareUpgradeCommitRemovesPreviousContainer(t *testing.T) {
	logPath := installFakeDocker(t)
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body := []byte(`{"dockerImage":"new:1","previousContainerName":"nimbus-prev-svc-test-123"}`)
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/upgrade-commit", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusOK { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	log, err := os.ReadFile(logPath); if err != nil { t.Fatal(err) }
	if !strings.Contains(string(log), "rm nimbus-prev-svc-test-123") { t.Fatalf("expected old container removal on commit: %s", string(log)) }
}

func TestSoftwareUpgradeRollbackRestoresPreviousContainer(t *testing.T) {
	logPath := installFakeDocker(t)
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body := []byte(`{"previousContainerName":"nimbus-prev-svc-test-123"}`)
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/upgrade-rollback", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusOK { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	log, err := os.ReadFile(logPath); if err != nil { t.Fatal(err) }
	commands := string(log)
	if !strings.Contains(commands, "rm -f nimbus-svc-test") || !strings.Contains(commands, "rename nimbus-prev-svc-test-123 nimbus-svc-test") || !strings.Contains(commands, "start nimbus-svc-test") { t.Fatalf("expected previous container restore sequence: %s", commands) }
}
func TestSoftwareUpgradeRestoresPreviousContainerWhenRunFails(t *testing.T) {
	logPath := installFakeDocker(t)
	t.Setenv("FAIL_RUN", "1")
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	rec := runUpgradeRequest(t, server)
	if rec.Code != http.StatusBadGateway { t.Fatalf("expected 502, got %d: %s", rec.Code, rec.Body.String()) }
	if !strings.Contains(rec.Body.String(), "previous container restored") { t.Fatalf("rollback response missing: %s", rec.Body.String()) }
	log, err := os.ReadFile(logPath)
	if err != nil { t.Fatal(err) }
	commands := string(log)
	if !strings.Contains(commands, "rename nimbus-prev-") || !strings.Contains(commands, "start nimbus-svc-test") {
		t.Fatalf("expected previous container rename and restart; commands: %s", commands)
	}
}

func TestSoftwareUpgradeDoesNotStopServiceWhenPullFails(t *testing.T) {
	logPath := installFakeDocker(t)
	t.Setenv("FAIL_PULL", "1")
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	rec := runUpgradeRequest(t, server)
	if rec.Code != http.StatusBadGateway { t.Fatalf("expected 502, got %d: %s", rec.Code, rec.Body.String()) }
	log, err := os.ReadFile(logPath)
	if err != nil { t.Fatal(err) }
	commands := string(log)
	if strings.Contains(commands, "stop --time") || strings.Contains(commands, "rename ") {
		t.Fatalf("service must not be stopped before target image is pulled; commands: %s", commands)
	}
}

func TestSoftwareUpgradeRollsBackUnhealthyReplacement(t *testing.T) {
	logPath := installFakeDocker(t)
	t.Setenv("UNHEALTHY", "1")
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
    server.healthWaitOverride = time.Millisecond
	rec := runUpgradeRequest(t, server)
	if rec.Code != http.StatusBadGateway { t.Fatalf("expected 502, got %d: %s", rec.Code, rec.Body.String()) }
	log, err := os.ReadFile(logPath)
	if err != nil { t.Fatal(err) }
	if !strings.Contains(string(log), "start nimbus-svc-test") { t.Fatalf("expected rollback restart, commands: %s", string(log)) }
}

func TestServiceInstallCreatesAndVerifiesContainer(t *testing.T) {
	logPath := installFakeDocker(t)
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body := []byte(`{"dockerImage":"new:1","cpuPercent":50,"ramMb":512,"diskGb":5,"startupCommand":[],"env":{"APP_ENV":"production"}}`)
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/install", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusOK { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	var result map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil { t.Fatal(err) }
	if result["status"] != "online" || result["running"] != true || result["installedImage"] != "new:1" || result["containerId"] != "new-container-id" {
		t.Fatalf("unexpected install verification response: %#v", result)
	}
	log, err := os.ReadFile(logPath); if err != nil { t.Fatal(err) }
	if !strings.Contains(string(log), "run -d --name nimbus-svc-test") || !strings.Contains(string(log), "-e APP_ENV=production") || !strings.Contains(string(log), "inspect nimbus-svc-test") {
		t.Fatalf("expected create, environment and inspect verification commands: %s", string(log))
	}
}

func TestMinecraftUpgradeVerifiesRequestedVersionFromStartupLogs(t *testing.T) {
	installFakeDocker(t)
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body := []byte(`{"dockerImage":"new:1","cpuPercent":50,"ramMb":512,"diskGb":5,"startupCommand":[],"env":{"VERSION":"1.21.11"},"versionProbe":"minecraft-log","expectedVersion":"1.21.11"}`)
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/upgrade", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusOK { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	var result map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil { t.Fatal(err) }
	if result["versionVerified"] != true || result["environmentVerified"] != true { t.Fatalf("expected verified application version and environment: %#v", result) }
}

func TestMinecraftLogVersionProbeRejectsDifferentVersion(t *testing.T) {
	logs := "Starting Minecraft server version 1.21.11"
	if !minecraftLogHasVersion(logs, "1.21.11") { t.Fatal("expected exact Minecraft version to match") }
	if minecraftLogHasVersion(logs, "1.21.1") { t.Fatal("must not match a shorter version prefix") }
}

func TestSoftwareUpgradeRollsBackWhenVersionEnvironmentIsMissing(t *testing.T) {
	logPath := installFakeDocker(t)
	t.Setenv("OMIT_VERSION", "1")
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body := []byte(`{"dockerImage":"new:1","cpuPercent":50,"ramMb":512,"diskGb":5,"startupCommand":[],"env":{"VERSION":"1.21.11"},"versionProbe":"minecraft-log","expectedVersion":"1.21.11"}`)
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/upgrade", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusBadGateway { t.Fatalf("expected 502, got %d: %s", rec.Code, rec.Body.String()) }
	log, err := os.ReadFile(logPath); if err != nil { t.Fatal(err) }
	if !strings.Contains(string(log), "rename nimbus-prev-") || !strings.Contains(string(log), "start nimbus-svc-test") { t.Fatalf("expected rollback after environment mismatch: %s", string(log)) }
}

func TestRuntimeVersionProbesUseFixedCommandsAndMatchExactVersion(t *testing.T) {
	installFakeDocker(t)
	cases := []struct { probe, expected string }{
		{"nodejs-version", "22.15.1"},
		{"python-version", "3.12.4"},
		{"php-version", "8.3.15"},
		{"go-version", "1.23.4"},
		{"java-version", "21.0.5"},
		{"mongodb-version", "8.0.4"},
		{"dotnet-version", "8.0.4"},
	}
	for _, test := range cases {
		output, err := runContainerVersionProbe("nimbus-svc-test", test.probe)
		if err != nil { t.Fatalf("%s probe failed: %v", test.probe, err) }
		if !versionOutputHasExpected(output, test.expected) { t.Fatalf("%s output %q did not match %s", test.probe, output, test.expected) }
	}
	if versionOutputHasExpected("v22.15.10", "22.15.1") { t.Fatal("runtime version probe must not match a shorter version prefix") }
}
func TestInitialInstallVerifiesRuntimeVersion(t *testing.T) {
	installFakeDocker(t)
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body, err := json.Marshal(map[string]any{
		"dockerImage": "new:1", "cpuPercent": 50, "ramMb": 512, "diskGb": 5,
		"env": map[string]string{}, "versionProbe": "nodejs-version", "expectedVersion": "22.15.1",
	})
	if err != nil { t.Fatal(err) }
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/install", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusOK { t.Fatalf("expected verified install, got %d: %s", rec.Code, rec.Body.String()) }
	var result map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil { t.Fatal(err) }
	if result["versionVerified"] != true { t.Fatalf("expected version verification in response: %#v", result) }
}

func TestInitialInstallRemovesContainerWhenVersionProbeFails(t *testing.T) {
	logPath := installFakeDocker(t)
	server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
	body, err := json.Marshal(map[string]any{
		"dockerImage": "new:1", "cpuPercent": 50, "ramMb": 512, "diskGb": 5,
		"env": map[string]string{}, "versionProbe": "nodejs-version", "expectedVersion": "20.0.0",
	})
	if err != nil { t.Fatal(err) }
	req := httptest.NewRequest(http.MethodPost, "/services/svc-test/install", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusBadGateway { t.Fatalf("expected version verification failure, got %d: %s", rec.Code, rec.Body.String()) }
	commands, err := os.ReadFile(logPath)
	if err != nil { t.Fatal(err) }
	if !strings.Contains(string(commands), "rm -f nimbus-svc-test") { t.Fatalf("unverified container should be removed: %s", commands) }
}

func TestParseOSRelease(t *testing.T) {
	osName, version := parseOSRelease([]byte("NAME=\"Ubuntu\"\nID=Ubuntu\nVERSION_ID=\"24.04\"\n"))
	if osName != "ubuntu" || version != "24.04" {
		t.Fatalf("unexpected OS release values: os=%q version=%q", osName, version)
	}
}

func TestCollectHeartbeatReportsArchitecture(t *testing.T) {
	hb, err := collectHeartbeat()
	if err != nil {
		t.Fatalf("collectHeartbeat returned an error: %v", err)
	}
	if hb.Architecture == "" {
		t.Fatal("expected detected CPU architecture in heartbeat")
	}
}


func TestMatchingServiceContainers(t *testing.T) {
	id := "6b0c49ae24be410ea0b0cca2"
	output := "nimbus-"+id+"\nnimbus-prev-"+id+"-123\nnimbus-"+id+"suffix\nnimbus-prev-"+id+"-unrelated\nother"
	names := matchingServiceContainers(id, output)
	if len(names) != 2 || names[0] != "nimbus-"+id || names[1] != "nimbus-prev-"+id+"-123" {
		t.Fatalf("unexpected deletion targets: %v", names)
	}
}

func TestDeleteAbsentServiceDoesNotCreateDataDirectory(t *testing.T) {
	installFakeDocker(t)
	dir := t.TempDir()
	server := NewAgentServer(&Config{DataDir: dir, AgentToken: "test-token", NodeID: "node-test"})
	id := "6b0c49ae24be410ea0b0cca2"
	req := httptest.NewRequest(http.MethodPost, "/services/"+id+"/delete", nil)
	rec := httptest.NewRecorder()
	server.handleService(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "deleted") {
		t.Fatalf("expected verified idempotent deletion: %d %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(filepath.Join(dir,"services",id)); !os.IsNotExist(err) {
		t.Fatalf("deletion must not create a service directory: %v", err)
	}
}

func TestDeleteRemovesOnlyMatchingContainersAndVerifiesAbsence(t *testing.T) {
	dir := t.TempDir()
	id := "6b0c49ae24be410ea0b0cca2"
	script := `#!/bin/sh
case "$1" in
ps)
  if [ -f "$DELETION_STATE" ]; then
    echo "nimbus-other"
  else
    echo "nimbus-$SERVICE_ID"
    echo "nimbus-prev-$SERVICE_ID-123"
    echo "nimbus-other"
  fi
  ;;
rm)
  [ "$#" -eq 4 ] && [ "$2" = "-f" ] && [ "$3" = "nimbus-$SERVICE_ID" ] && [ "$4" = "nimbus-prev-$SERVICE_ID-123" ] || exit 1
  touch "$DELETION_STATE"
  # Docker can report a failure after a container has already disappeared.
  exit 1
  ;;
*) exit 1 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(script), 0755); err != nil { t.Fatal(err) }
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("SERVICE_ID", id)
	t.Setenv("DELETION_STATE", filepath.Join(dir, "gone"))
	server := NewAgentServer(&Config{DataDir: dir})
	for attempt := 0; attempt < 2; attempt++ {
		rec := httptest.NewRecorder()
		server.handleService(rec, httptest.NewRequest(http.MethodPost, "/services/"+id+"/delete", nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "\"absenceVerified\":true") {
			t.Fatalf("not verified on attempt %d: %d %s", attempt, rec.Code, rec.Body.String())
		}
	}
}

func TestDeleteDoesNotClaimSuccessWhenDockerUnavailable(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte("#!/bin/sh\nexit 1\n"), 0755); err != nil { t.Fatal(err) }
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	server := NewAgentServer(&Config{DataDir: dir})
	rec := httptest.NewRecorder()
	server.handleService(rec, httptest.NewRequest(http.MethodPost, "/services/6b0c49ae24be410ea0b0cca2/delete", nil))
	if rec.Code != http.StatusBadGateway { t.Fatalf("unreachable Docker must not confirm deletion: %d %s", rec.Code, rec.Body.String()) }
}

func TestMinecraftStartupBudgetIsVersionIndependent(t *testing.T) {
    for _, image := range []string{"itzg/minecraft-server:java8", "itzg/minecraft-server:java21", "docker.io/itzg/minecraft-server:java25", "itzg/minecraft-server@sha256:abcd"} {
        if got := startupHealthBudget(image, ""); got != 15*time.Minute { t.Fatalf("%s budget = %v", image, got) }
    }
    if got := startupHealthBudget("custom/server:latest", "minecraft-log"); got != 15*time.Minute { t.Fatalf("Minecraft probe budget = %v", got) }
    if got := startupHealthBudget("nginx:alpine", ""); got != 4*time.Minute { t.Fatalf("Other image budget = %v", got) }
}

func TestInitialInstallStillRejectsUnhealthyContainer(t *testing.T) {
    logPath := installFakeDocker(t)
    t.Setenv("UNHEALTHY", "1")
    server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
    server.healthWaitOverride = time.Millisecond
    body := []byte(`{"dockerImage":"new:1","cpuPercent":36,"ramMb":1048,"diskGb":10,"env":{"VERSION":"1.21.11"},"versionProbe":"minecraft-log","expectedVersion":"1.21.11"}`)
    rec := httptest.NewRecorder()
    req := httptest.NewRequest(http.MethodPost, "/services/svc-test/install", bytes.NewReader(body))
    server.handleService(rec, req)
    if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "health check did not become healthy") { t.Fatalf("unexpected result: %d %s", rec.Code, rec.Body.String()) }
    log, err := os.ReadFile(logPath)
    if err != nil || !strings.Contains(string(log), "rm -f nimbus-svc-test") { t.Fatalf("failed install cleanup not confirmed: %v %s", err, log) }
}

func TestMinecraftInstallWaitsForUnhealthyStartupToRecover(t *testing.T) {
    logPath := installFakeDocker(t)
    t.Setenv("RECOVER_HEALTH", "1")
    server := NewAgentServer(&Config{DataDir: t.TempDir(), AgentToken: "test-token", NodeID: "node-test"})
    body := []byte(`{"dockerImage":"new:1","cpuPercent":36,"ramMb":1048,"diskGb":10,"env":{"VERSION":"1.21.11"},"versionProbe":"minecraft-log","expectedVersion":"1.21.11"}`)
    rec := httptest.NewRecorder()
    req := httptest.NewRequest(http.MethodPost, "/services/svc-test/install", bytes.NewReader(body))
    server.handleService(rec, req)
    if rec.Code != http.StatusOK { t.Fatalf("expected recovery and verification: %d %s", rec.Code, rec.Body.String()) }
    var result map[string]any
    if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || result["healthStatus"] != "healthy" || result["versionVerified"] != true { t.Fatalf("unexpected result %#v, %v", result, err) }
    log, err := os.ReadFile(logPath)
    if err != nil || strings.Contains(string(log), "rm -f nimbus-svc-test") { t.Fatalf("healthy container must not be removed: %v %s", err, log) }
}
