package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestServiceMetrics(t *testing.T) {
	dir := t.TempDir()
	id := "0123456789abcdef01234567"
	if err := os.MkdirAll(filepath.Join(dir, "services", id), 0755); err != nil { t.Fatal(err) }
	fake := filepath.Join(dir, "docker")
	script := "#!/bin/sh\ncase \"$1\" in\ninspect) printf '%s %s %s\\n' \"$NIMBUS_TEST_RUNNING\" \"$NIMBUS_TEST_STARTED_AT\" '{\"25565/tcp\":[{\"HostPort\":\"4001\"}]}' ;;\nstats) printf '%s\\n' '{\"CPUPerc\":\"12.5%\",\"MemUsage\":\"128MiB / 1GiB\",\"NetIO\":\"1kB / 2kB\",\"BlockIO\":\"3kB / 4kB\"}' ;;\n*) exit 1 ;;\nesac\n"
	if err := os.WriteFile(fake, []byte(script), 0755); err != nil { t.Fatal(err) }
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	t.Setenv("NIMBUS_TEST_RUNNING", "true")
	t.Setenv("NIMBUS_TEST_STARTED_AT", time.Now().Add(-2*time.Minute).UTC().Format(time.RFC3339Nano))
	s := &AgentServer{cfg: &Config{DataDir: dir}}
	req := httptest.NewRequest(http.MethodGet, "/services/"+id+"/metrics", nil)
	w := httptest.NewRecorder()
	s.serviceMetrics(w, req, id)
	if w.Code != http.StatusOK { t.Fatalf("unexpected status %d: %s", w.Code, w.Body.String()) }
	var result struct { Running bool `json:"running"`; CPU string `json:"cpu"`; Ports []int `json:"ports"`; UptimeSeconds *int64 `json:"uptimeSeconds"` }
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil { t.Fatal(err) }
	if !result.Running || result.CPU != "12.5%" || len(result.Ports) != 1 || result.Ports[0] != 4001 { t.Fatalf("unexpected result %+v", result) }
	if result.UptimeSeconds == nil || *result.UptimeSeconds < 120 || *result.UptimeSeconds > 135 { t.Fatalf("unexpected uptime: %v", w.Body.String()) }
	t.Setenv("NIMBUS_TEST_RUNNING", "false")
	offline := httptest.NewRecorder()
	s.serviceMetrics(offline, req, id)
	if offline.Code != http.StatusOK { t.Fatalf("offline metrics failed: %d: %s", offline.Code, offline.Body.String()) }
	result.Running, result.UptimeSeconds = true, nil
	if err := json.Unmarshal(offline.Body.Bytes(), &result); err != nil { t.Fatal(err) }
	if result.Running || result.UptimeSeconds != nil { t.Fatalf("offline container reported running or uptime: %s", offline.Body.String()) }
	bad := httptest.NewRecorder()
	s.serviceMetrics(bad, req, "../../etc")
	if bad.Code != http.StatusBadRequest { t.Fatalf("invalid ID accepted: %d", bad.Code) }
}
