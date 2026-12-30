package main

import (
	"context"
	"strconv"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// AgentServer exposes a narrow, authenticated operation API. Every request
// must present the per-node credential; commands never reach a host shell —
// they map to a fixed set of docker operations.
type AgentServer struct {
	cfg   *Config
	mux   *http.ServeMux
	state sync.Map // serviceId -> containerID
	serviceLocks sync.Map // exact service IDs currently undergoing lifecycle operations
	healthWaitOverride time.Duration // tests can exercise timeout paths without waiting minutes
}

func NewAgentServer(cfg *Config) *AgentServer {
	s := &AgentServer{cfg: cfg}
	s.mux = http.NewServeMux()
	s.mux.Handle("/virtual-machines/", s.auth(http.HandlerFunc(s.handleNativeVM)))
	s.mux.Handle("/node/diagnostics", s.auth(http.HandlerFunc(handleNodeDiagnostics)))
	s.mux.Handle("/services/", s.auth(http.HandlerFunc(s.handleService)))
	s.mux.Handle("/backups/", s.auth(http.HandlerFunc(s.handleBackup)))
	s.mux.Handle("/files/", s.auth(http.HandlerFunc(handleFiles(s))))
	s.mux.Handle("/logs/", s.auth(http.HandlerFunc(handleLogs(s))))
	s.mux.Handle("/exec/", s.auth(http.HandlerFunc(handleExec(s))))
	return s
}

func (s *AgentServer) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nodeID := r.Header.Get("X-Nimbus-Node")
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if nodeID == "" || token == "" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		// Constant-time comparison of the stored node credential.
		expected := sha256.Sum256([]byte(s.cfg.AgentToken))
		provided := sha256.Sum256([]byte(token))
		idOK := subtle.ConstantTimeCompare([]byte(nodeID), []byte(s.cfg.NodeID))
		tokOK := subtle.ConstantTimeCompare(expected[:], provided[:])
		if idOK != 1 || tokOK != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// servicePath resolves the data dir and guards against path traversal.
func (s *AgentServer) servicePath(serviceID string) (string, error) {
	if strings.ContainsAny(serviceID, "/\\") || strings.Contains(serviceID, "..") {
		return "", fmt.Errorf("invalid service id")
	}
	dir := filepath.Join(s.cfg.DataDir, "services", serviceID)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	return dir, nil
}

// Seed the editable MOTD once. An existing properties file (including a symlink)
// is never overwritten; do not set MOTD in Docker env on every restart.
func seedMinecraftMOTD(dir string) error {
	f, err := os.OpenFile(filepath.Join(dir, "server.properties"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if os.IsExist(err) { return nil }
	if err != nil { return err }
	_, err = f.WriteString(`motd=\u00a79\u00a7l A server by \u00a7nNimbus\u00a7n` + "\n")
	closeErr := f.Close()
	if err != nil { return err }
	return closeErr
}

// Store bounded startup output locally before cleanup, outside customer data.
// Never send raw logs in API errors because application logs may contain secrets.
func (s *AgentServer) captureInstallDiagnostics(serviceID, container string) {
	output, _ := docker("logs", "--tail", "100", container)
	if len(output) > 32768 { output = output[len(output)-32768:] }
	dir := filepath.Join(s.cfg.DataDir, "install-diagnostics")
	if os.MkdirAll(dir, 0700) != nil { return }
	file, err := os.CreateTemp(dir, serviceID+"-*.log")
	if err != nil { return }
	_, _ = file.WriteString(output)
	_ = file.Close()
}

func hasContainerEnvironment(entries []string, key, value string) bool {
	for _, entry := range entries {
		if entry == key+"="+value { return true }
	}
	return false
}

func minecraftLogHasVersion(logs, expected string) bool {
	if expected == "" || len(expected) > 100 { return false }
	for _, line := range strings.Split(logs, "\n") {
		lower := strings.ToLower(line)
		for _, prefix := range []string{"starting minecraft server version ", "loading minecraft "} {
			index := strings.Index(lower, prefix)
			if index < 0 { continue }
			rest := strings.TrimSpace(line[index+len(prefix):])
			fields := strings.Fields(rest)
			if len(fields) == 0 { continue }
			version := strings.Trim(fields[0], "\"'[](){}:,.")
			if version == expected { return true }
		}
	}
	return false
}

func versionOutputHasExpected(output, expected string) bool {
	expected = strings.TrimSpace(strings.TrimPrefix(expected, "v"))
	if expected == "" || len(expected) > 100 { return false }
	pattern := regexp.MustCompile(`(?i)(?:^|[^0-9])v?` + regexp.QuoteMeta(expected) + `(?:$|[^0-9])`)
	return pattern.MatchString(output)
}

func runContainerVersionProbe(container, probe string) (string, error) {
	var command []string
	switch probe {
	case "nodejs-version": command = []string{"node", "--version"}
	case "python-version":
		output, err := docker("exec", container, "python", "--version")
		if err == nil { return output, nil }
		return docker("exec", container, "python3", "--version")
	case "php-version": command = []string{"php", "--version"}
	case "go-version": command = []string{"go", "version"}
	case "java-version": command = []string{"java", "-version"}
	case "dotnet-version": command = []string{"dotnet", "--version"}
	case "mongodb-version": command = []string{"mongod", "--version"}
	default: return "", fmt.Errorf("unsupported application version probe")
	}
	args := append([]string{"exec", container}, command...)
	return docker(args...)
}

// Minecraft can spend several minutes on initial downloads, Paper remapping
// and world generation, especially under fractional CPU allocations. "Unhealthy"
// during startup is not proof of a crash. Still require real readiness.
func startupHealthBudget(image, versionProbe string) time.Duration {
    image = strings.TrimPrefix(strings.TrimPrefix(strings.ToLower(image), "docker.io/"), "index.docker.io/")
    if versionProbe == "minecraft-log" || image == "itzg/minecraft-server" || strings.HasPrefix(image, "itzg/minecraft-server:") || strings.HasPrefix(image, "itzg/minecraft-server@") {
        return 15 * time.Minute
    }
    return 4 * time.Minute
}

func (s *AgentServer) healthBudget(image, versionProbe string) time.Duration {
    if s.healthWaitOverride > 0 { return s.healthWaitOverride }
    return startupHealthBudget(image, versionProbe)
}

func (s *AgentServer) handleService(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/") // services/<id>/<op>
	if len(parts) != 3 {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	serviceID, op := parts[1], parts[2]
	if op == "capabilities" && r.Method == http.MethodGet { quota,status:=s.quotaStatus(s.cfg.DataDir); writeJSON(w, map[string]any{"minecraftPortPublishing": true,"diskQuotaRequired":s.cfg.RequireDiskQuota,"diskQuotaConfigured":quota,"diskQuotaStatus":status}); return }
	if op == "metrics" && r.Method == http.MethodGet { s.serviceMetrics(w, r, serviceID); return }
	// Serialize lifecycle operations, including a timed-out install still running.
	if (op == "delete" || op == "presence" || op == "prepare-reinstall") && !regexp.MustCompile("^[a-fA-F0-9]{24}$").MatchString(serviceID) {
		http.Error(w, "invalid service id", http.StatusBadRequest)
		return
	}
	if _, busy := s.serviceLocks.LoadOrStore(serviceID, struct{}{}); busy {
		http.Error(w, "service operation in progress; retry shortly", http.StatusConflict)
		return
	}
	defer s.serviceLocks.Delete(serviceID)
	if op == "migration-verify" {s.migrationVerify(w,r,serviceID);return}
	if op == "delete" || op == "presence" || op == "prepare-reinstall" {
		if ((op == "delete" || op == "prepare-reinstall") && r.Method != http.MethodPost) || (op == "presence" && r.Method != http.MethodGet) {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		// Bound Docker CLI calls even if the engine stops responding.
		budget := 80*time.Second
        if op == "prepare-reinstall" { budget = 160*time.Second }
        ctx, cancel := context.WithTimeout(r.Context(), budget)
		defer cancel()
		names, err := serviceContainers(ctx, serviceID)
		if err != nil {
			http.Error(w, "Docker unavailable; could not verify service containers", http.StatusBadGateway)
			return
		}
		if op == "presence" {
			writeJSON(w, map[string]any{"absent": len(names) == 0})
			return
		}
        if op == "prepare-reinstall" {
            // Do not discard an interrupted upgrade's recovery container.
            if len(names) > 1 || (len(names) == 1 && names[0] != "nimbus-"+serviceID) {
                http.Error(w, "pending upgrade recovery; refusing reinstall", http.StatusConflict)
                return
            }
            if len(names) == 1 {
                if _, err := dockerWithContext(ctx, "stop", "--time", "120", names[0]); err != nil {
                    http.Error(w, "could not confirm graceful stop; reinstall not started", http.StatusBadGateway)
                    return
                }
                if _, err := dockerWithContext(ctx, "rm", names[0]); err != nil {
                    http.Error(w, "could not remove stopped container; reinstall not started", http.StatusBadGateway)
                    return
                }
            }
            remaining, err := serviceContainers(ctx, serviceID)
            if err != nil || len(remaining) != 0 {
                http.Error(w, "container absence not verified; reinstall not started", http.StatusBadGateway)
                return
            }
            s.state.Delete(serviceID)
            writeJSON(w, map[string]any{"absenceVerified": true, "dataRetained": true})
            return
        }
		if len(names) > 0 {
			// Use only previously verified exact names; no volume or data removal.
			// Docker may return a nonzero exit if a container disappears concurrently.
			_, _ = dockerWithContext(ctx, append([]string{"rm", "-f"}, names...)...)
		}
		remaining, err := serviceContainers(ctx, serviceID)
		if err != nil || len(remaining) != 0 {
			http.Error(w, "container removal not verified; retry deletion", http.StatusBadGateway)
			return
		}
		s.state.Delete(serviceID)
		writeJSON(w, map[string]any{"status": "deleted", "dataRetained": true, "absenceVerified": true})
		return
	}
	dir, err := s.servicePath(serviceID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	var req struct {
		DockerImage    string   `json:"dockerImage"`
		CPUPercent     int      `json:"cpuPercent"`
		RAMMb          int      `json:"ramMb"`
		HostPort       int      `json:"hostPort"`
		DiskGb         int      `json:"diskGb"`
		StartupCommand []string `json:"startupCommand"`
		Env            map[string]string `json:"env"`
		VersionProbe string `json:"versionProbe"`
		ExpectedVersion string `json:"expectedVersion"`
		PreviousContainerName string `json:"previousContainerName"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	type inspectResult struct { ID string `json:"Id"`; HostConfig struct { PortBindings map[string][]struct { HostIP string `json:"HostIp"`; HostPort string `json:"HostPort"` } `json:"PortBindings"` } `json:"HostConfig"`; Config struct { Image string `json:"Image"`; Env []string `json:"Env"` } `json:"Config"`; State struct { Running bool `json:"Running"`; Health *struct { Status string `json:"Status"` } `json:"Health"` } `json:"State"` }

	switch op {
	case "install":
        if os.Getenv("NIMBUS_KVM_ENABLED")=="true"{http.Error(w,"node reserved for native KVM",http.StatusConflict);return}
        if s.cfg.RequireDiskQuota {
            if !quotaService.MatchString(serviceID)||r.Method!=http.MethodPost {http.Error(w,"invalid quota install request",http.StatusBadRequest);return}
            ctx,cancel:=context.WithTimeout(r.Context(),120*time.Second)
            err:=s.ensureDiskQuota(ctx,serviceID,dir,req.DiskGb);cancel()
            if err!=nil{http.Error(w,"required disk quota could not be verified; installation refused",http.StatusConflict);return}
        }
        if req.DockerImage == "itzg/minecraft-server" || strings.HasPrefix(req.DockerImage, "itzg/minecraft-server:") || strings.HasPrefix(req.DockerImage, "itzg/minecraft-server@") {
            if err := seedMinecraftMOTD(dir); err != nil { http.Error(w, "could not initialize Minecraft server properties", http.StatusInternalServerError); return }
        }
		args := []string{"run", "-d", "--name", "nimbus-" + serviceID,
			"--memory", fmt.Sprintf("%dm", req.RAMMb),
			"--cpus", fmt.Sprintf("%.2f", float64(req.CPUPercent)/100.0),
			"--restart", "no",
			"--security-opt", "no-new-privileges",
            "--log-driver","json-file","--log-opt","max-size=10m","--log-opt","max-file=3",
			"-v", dir + ":/data",
			"-w", "/data"}
		if s.cfg.RequireDiskQuota {args=append(args,"--storage-opt",fmt.Sprintf("size=%dG",req.DiskGb))}
		if req.HostPort != 0 {
			if req.HostPort < 1024 || req.HostPort > 65535 { http.Error(w, "invalid host port", http.StatusBadRequest); return }
			args = append(args, "-p", fmt.Sprintf("%d:25565/tcp", req.HostPort))
		}
		for k, v := range req.Env {
			args = append(args, "-e", k+"="+v)
		}
		args = append(args, req.DockerImage)
		args = append(args, req.StartupCommand...)
	containerID, runErr := dockerWithTimeout(8*time.Minute, args...)
	if runErr != nil {
		http.Error(w, "container installation failed (Docker run); check image availability, resource limits and existing container name", http.StatusBadGateway)
		return
	}
	inspectJSON, inspectErr := dockerWithTimeout(15*time.Second, "inspect", "nimbus-"+serviceID)
	var inspected []inspectResult
	if inspectErr == nil { inspectErr = json.Unmarshal([]byte(inspectJSON), &inspected) }
	for deadline := time.Now().Add(s.healthBudget(req.DockerImage, req.VersionProbe)); inspectErr == nil && len(inspected) > 0 && inspected[0].State.Running && inspected[0].State.Health != nil && inspected[0].State.Health.Status != "healthy" && time.Now().Before(deadline); {
		time.Sleep(2 * time.Second)
		inspectJSON, inspectErr = dockerWithTimeout(15*time.Second, "inspect", "nimbus-"+serviceID)
		inspected = nil
		if inspectErr == nil { inspectErr = json.Unmarshal([]byte(inspectJSON), &inspected) }
	}
	if inspectErr != nil || len(inspected) == 0 || !inspected[0].State.Running || inspected[0].Config.Image != req.DockerImage || (inspected[0].State.Health != nil && inspected[0].State.Health.Status != "healthy") {
        reason := "container inspection or image verification failed"
        if len(inspected) > 0 {
            if !inspected[0].State.Running { reason = "container stopped during startup; check container logs and memory allocation" } else if inspected[0].State.Health != nil { reason = "container health check did not become healthy: " + inspected[0].State.Health.Status }
        }
        s.captureInstallDiagnostics(serviceID, "nimbus-"+serviceID)
		_, _ = docker("rm", "-f", "nimbus-"+serviceID)
        http.Error(w, reason, http.StatusBadGateway)
		return
	}
	environmentVerified := true
	for key, value := range req.Env { if !hasContainerEnvironment(inspected[0].Config.Env, key, value) { environmentVerified = false; break } }
	if !environmentVerified {
		s.captureInstallDiagnostics(serviceID, "nimbus-"+serviceID)
		_, _ = docker("rm", "-f", "nimbus-"+serviceID)
		http.Error(w, "new container environment verification failed", http.StatusBadGateway)
		return
	}
	versionVerified := req.VersionProbe == ""
	if req.VersionProbe == "minecraft-log" {
		for deadline := time.Now().Add(4*time.Minute); time.Now().Before(deadline); {
			logs, logErr := dockerWithTimeout(10*time.Second, "logs", "--tail", "500", "nimbus-"+serviceID)
			if logErr == nil && minecraftLogHasVersion(logs, req.ExpectedVersion) { versionVerified = true; break }
			time.Sleep(2 * time.Second)
		}
	} else if req.VersionProbe != "" {
		for attempt := 0; attempt < 5; attempt++ {
			output, probeErr := runContainerVersionProbe("nimbus-"+serviceID, req.VersionProbe)
			if probeErr == nil && versionOutputHasExpected(output, req.ExpectedVersion) { versionVerified = true; break }
			time.Sleep(2 * time.Second)
		}
	}
	if !versionVerified {
		s.captureInstallDiagnostics(serviceID, "nimbus-"+serviceID)
		_, _ = docker("rm", "-f", "nimbus-"+serviceID)
		http.Error(w, "new container failed application version verification", http.StatusBadGateway)
		return
	}
	// Do not report success for a container that exited during version verification.
	finalJSON, finalErr := docker("inspect", "nimbus-"+serviceID)
	inspected = nil
	if finalErr == nil { finalErr = json.Unmarshal([]byte(finalJSON), &inspected) }
	if finalErr != nil || len(inspected) == 0 || !inspected[0].State.Running || (inspected[0].State.Health != nil && inspected[0].State.Health.Status != "healthy") {
		s.captureInstallDiagnostics(serviceID, "nimbus-"+serviceID)
		_, _ = docker("rm", "-f", "nimbus-"+serviceID)
		http.Error(w, "container stopped during startup; check container logs and memory allocation", http.StatusBadGateway)
		return
	}
	if _, err := docker("update", "--restart", "unless-stopped", "nimbus-"+serviceID); err != nil {
		s.captureInstallDiagnostics(serviceID, "nimbus-"+serviceID)
		_, _ = docker("rm", "-f", "nimbus-"+serviceID)
		http.Error(w, "container restart policy could not be configured", http.StatusBadGateway)
		return
	}
	if req.HostPort != 0 {
		verified := false
		for _, binding := range inspected[0].HostConfig.PortBindings["25565/tcp"] { if binding.HostPort == strconv.Itoa(req.HostPort) { verified = true } }
		if !verified { s.captureInstallDiagnostics(serviceID, "nimbus-"+serviceID); _, _ = docker("rm", "-f", "nimbus-"+serviceID); http.Error(w, "container port mapping not verified", http.StatusBadGateway); return }
	}
	healthStatus := "not-configured"
	if inspected[0].State.Health != nil { healthStatus = inspected[0].State.Health.Status }
	writeJSON(w, map[string]any{"status": "online", "containerId": strings.TrimSpace(containerID), "installedImage": inspected[0].Config.Image, "running": inspected[0].State.Running, "healthStatus": healthStatus, "publishedPort": req.HostPort, "environmentVerified": environmentVerified, "versionVerified": versionVerified})
	case "start":
		_, err := docker("start", "nimbus-"+serviceID)
		reply(w, err, map[string]string{"status": "online"})
	case "stop":
		_, err := docker("stop", "--time", "30", "nimbus-"+serviceID)
		reply(w, err, map[string]string{"status": "offline"})
	case "restart":
		_, err := docker("restart", "nimbus-"+serviceID)
		reply(w, err, map[string]string{"status": "online"})
	case "upgrade":
        if os.Getenv("NIMBUS_KVM_ENABLED")=="true"{http.Error(w,"node reserved for native KVM",http.StatusConflict);return}
		if req.DockerImage == "" { http.Error(w, "missing target Docker image", http.StatusBadRequest); return }
		// Pull before touching the running container so registry failures are harmless.
		if _, err := dockerWithTimeout(8*time.Minute, "pull", req.DockerImage); err != nil { http.Error(w, "could not pull target image: "+err.Error(), http.StatusBadGateway); return }
		oldName := "nimbus-" + serviceID
		previousName := fmt.Sprintf("nimbus-prev-%s-%d", serviceID, time.Now().UnixNano())
		existingJSON, existingErr := docker("inspect", oldName)
		var existing []inspectResult
		if existingErr == nil { existingErr = json.Unmarshal([]byte(existingJSON), &existing) }
		if existingErr != nil || len(existing) == 0 {
			http.Error(w, "existing service container could not be inspected; refusing an in-place upgrade", http.StatusNotFound)
			return
		}
		// Preserve the currently running container's environment by default.
		// Explicitly supplied values override existing values without dropping
		// unrelated secrets or runtime configuration.
		environment := make(map[string]string, len(existing[0].Config.Env)+len(req.Env))
		for _, entry := range existing[0].Config.Env {
			key, value, ok := strings.Cut(entry, "=")
			if ok && key != "" { environment[key] = value }
		}
		for key, value := range req.Env {
			if strings.TrimSpace(key) != "" { environment[key] = value }
		}
		if _, err := docker("stop", "--time", "30", oldName); err != nil { http.Error(w, "could not stop existing container: "+err.Error(), http.StatusBadGateway); return }
        if s.cfg.RequireDiskQuota {
            ctx,cancel:=context.WithTimeout(r.Context(),120*time.Second)
            quotaErr:=s.ensureDiskQuota(ctx,serviceID,dir,req.DiskGb);cancel()
            if quotaErr!=nil {
                if _, startErr:=docker("start",oldName);startErr!=nil{http.Error(w,"disk quota verification failed and original container needs administrator attention",http.StatusInternalServerError);return}
                http.Error(w,"required disk quota could not be verified; upgrade refused",http.StatusConflict);return
            }
        }
		if _, err := docker("rename", oldName, previousName); err != nil { _, _ = docker("start", oldName); http.Error(w, "could not stage existing container: "+err.Error(), http.StatusBadGateway); return }
		rollback := func() error {
			s.captureInstallDiagnostics(serviceID, oldName)
			_, _ = docker("rm", "-f", oldName)
			if _, err := docker("rename", previousName, oldName); err != nil { return err }
			if _, err := docker("start", oldName); err != nil { return err }
			return nil
		}
		args := []string{"run", "-d", "--name", oldName, "--memory", fmt.Sprintf("%dm", req.RAMMb), "--cpus", fmt.Sprintf("%.2f", float64(req.CPUPercent)/100.0), "--restart", "unless-stopped", "--security-opt", "no-new-privileges", "-v", dir + ":/data", "-w", "/data"}
		args=append(args,"--log-driver","json-file","--log-opt","max-size=10m","--log-opt","max-file=3")
        if s.cfg.RequireDiskQuota {args=append(args,"--storage-opt",fmt.Sprintf("size=%dG",req.DiskGb))}
		// Preserve published ports across replacement; never publish new ports implicitly.
		for target, bindings := range existing[0].HostConfig.PortBindings {
			for _, binding := range bindings {
				address := binding.HostIP
				if strings.Contains(address, ":") { address = "[" + address + "]" }
				mapping := binding.HostPort + ":" + target
				if address != "" { mapping = address + ":" + mapping }
				args = append(args, "-p", mapping)
			}
		}
		for k, v := range environment { args = append(args, "-e", k+"="+v) }
		args = append(args, req.DockerImage)
		args = append(args, req.StartupCommand...)
		containerID, runErr := dockerWithTimeout(8*time.Minute, args...)
		if runErr != nil { if rollbackErr := rollback(); rollbackErr != nil { http.Error(w, "upgrade failed and automatic rollback needs administrator attention: "+rollbackErr.Error(), http.StatusInternalServerError); return }; http.Error(w, "new container failed to start; previous container restored: "+runErr.Error(), http.StatusBadGateway); return }
		inspectJSON, inspectErr := dockerWithTimeout(15*time.Second, "inspect", oldName)
		var inspected []inspectResult
		if inspectErr == nil { inspectErr = json.Unmarshal([]byte(inspectJSON), &inspected) }
		// Apply the same slow-start readiness budget to replacement containers.
		for deadline := time.Now().Add(s.healthBudget(req.DockerImage, req.VersionProbe)); inspectErr == nil && len(inspected) > 0 && inspected[0].State.Running && inspected[0].State.Health != nil && inspected[0].State.Health.Status != "healthy" && time.Now().Before(deadline); {
			time.Sleep(2 * time.Second)
			inspectJSON, inspectErr = dockerWithTimeout(15*time.Second, "inspect", oldName)
			inspected = nil
			if inspectErr == nil { inspectErr = json.Unmarshal([]byte(inspectJSON), &inspected) }
		}
		if inspectErr != nil || len(inspected) == 0 || !inspected[0].State.Running || inspected[0].Config.Image != req.DockerImage || (inspected[0].State.Health != nil && inspected[0].State.Health.Status != "healthy") {
			if rollbackErr := rollback(); rollbackErr != nil { http.Error(w, "verification failed and automatic rollback needs administrator attention: "+rollbackErr.Error(), http.StatusInternalServerError); return }
			http.Error(w, "new container did not pass image/running verification; previous container restored", http.StatusBadGateway)
			return
		}
		environmentVerified := true
		for key, value := range req.Env { if !hasContainerEnvironment(inspected[0].Config.Env, key, value) { environmentVerified = false; break } }
		if !environmentVerified {
			if rollbackErr := rollback(); rollbackErr != nil { http.Error(w, "environment verification failed and rollback needs administrator attention: "+rollbackErr.Error(), http.StatusInternalServerError); return }
			http.Error(w, "new container environment did not match requested version settings; previous container restored", http.StatusBadGateway)
			return
		}
		versionVerified := req.VersionProbe == ""
		if req.VersionProbe == "minecraft-log" {
			for deadline := time.Now().Add(4*time.Minute); time.Now().Before(deadline); {
				logs, logErr := dockerWithTimeout(10*time.Second, "logs", "--tail", "500", oldName)
				if logErr == nil && minecraftLogHasVersion(logs, req.ExpectedVersion) { versionVerified = true; break }
				time.Sleep(2 * time.Second)
			}
		} else if req.VersionProbe != "" {
			for attempt := 0; attempt < 5; attempt++ {
				output, probeErr := runContainerVersionProbe(oldName, req.VersionProbe)
				if probeErr == nil && versionOutputHasExpected(output, req.ExpectedVersion) { versionVerified = true; break }
				time.Sleep(2 * time.Second)
			}
		}
		if !versionVerified {
			if rollbackErr := rollback(); rollbackErr != nil { http.Error(w, "application version verification failed and rollback needs administrator attention: "+rollbackErr.Error(), http.StatusInternalServerError); return }
			http.Error(w, "requested application version was not confirmed by the configured runtime probe; previous container restored", http.StatusBadGateway)
			return
		}
		// Keep the previous stopped container until the API commits its database update.
		writeJSON(w, map[string]any{"status": "online", "containerId": strings.TrimSpace(containerID), "installedImage": inspected[0].Config.Image, "running": inspected[0].State.Running, "environmentVerified": environmentVerified, "versionVerified": versionVerified, "previousContainerName": previousName, "healthStatus": func() string { if inspected[0].State.Health == nil { return "not-configured" }; return inspected[0].State.Health.Status }()})
	case "upgrade-commit":
		if !strings.HasPrefix(req.PreviousContainerName, "nimbus-prev-"+serviceID+"-") { http.Error(w, "invalid previous container reference", http.StatusBadRequest); return }
		currentJSON, currentErr := docker("inspect", "nimbus-"+serviceID)
		var current []inspectResult
		if currentErr == nil { currentErr = json.Unmarshal([]byte(currentJSON), &current) }
		if currentErr != nil || len(current) == 0 || !current[0].State.Running || (req.DockerImage != "" && current[0].Config.Image != req.DockerImage) { http.Error(w, "replacement container is not verified; previous container retained", http.StatusBadGateway); return }
		if _, previousErr := docker("inspect", req.PreviousContainerName); previousErr == nil {
			if _, removeErr := docker("rm", req.PreviousContainerName); removeErr != nil { http.Error(w, "replacement is active but previous container cleanup failed: "+removeErr.Error(), http.StatusBadGateway); return }
		}
		writeJSON(w, map[string]any{"status": "committed", "previousContainerRemoved": true})
	case "upgrade-rollback":
		if !strings.HasPrefix(req.PreviousContainerName, "nimbus-prev-"+serviceID+"-") { http.Error(w, "invalid previous container reference", http.StatusBadRequest); return }
		oldName := "nimbus-" + serviceID
		_, _ = docker("rm", "-f", oldName)
		if _, renameErr := docker("rename", req.PreviousContainerName, oldName); renameErr != nil { http.Error(w, "could not restore previous container: "+renameErr.Error(), http.StatusInternalServerError); return }
		if _, startErr := docker("start", oldName); startErr != nil { http.Error(w, "previous container was restored but could not be started: "+startErr.Error(), http.StatusInternalServerError); return }
		restoredJSON, restoredErr := docker("inspect", oldName)
		var restored []inspectResult
		if restoredErr == nil { restoredErr = json.Unmarshal([]byte(restoredJSON), &restored) }
		if restoredErr != nil || len(restored) == 0 || !restored[0].State.Running { http.Error(w, "previous container did not pass running verification", http.StatusInternalServerError); return }
		writeJSON(w, map[string]any{"status": "rolled-back", "containerId": strings.TrimSpace(restored[0].ID), "running": true})
	case "reinstall":
		_, _ = docker("rm", "-f", "nimbus-"+serviceID)
		if err := os.RemoveAll(dir); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if err := os.MkdirAll(dir, 0o750); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		reply(w, nil, map[string]string{"status": "offline"})
	default:
		http.Error(w, "unknown operation", http.StatusNotFound)
	}
}

// handleBackup creates tar+sha256 snapshots and staged restores.
func (s *AgentServer) handleBackup(w http.ResponseWriter, r *http.Request) {
	op := strings.TrimPrefix(r.URL.Path, "/backups/")
	var req struct {
		ServiceID string `json:"serviceId"`
		BackupID  string `json:"backupId"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	dir, err := s.servicePath(req.ServiceID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	backupDir := filepath.Join(s.cfg.DataDir, "backups")
	_ = os.MkdirAll(backupDir, 0o750)
	if !regexp.MustCompile(`^[a-fA-F0-9]{24}$`).MatchString(req.BackupID) {
		http.Error(w, "invalid backup ID", http.StatusBadRequest); return
	}
	target := filepath.Join(backupDir, req.BackupID+".tar.zst")

	switch op {
	case "create":
		out, err := os.Create(target)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		tar := command("tar", "-cf", "-", "-C", dir, ".")
		tar.Stdout = out
		if err := tar.Run(); err != nil {
			out.Close()
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		out.Close()
		sum, size, err := checksumFile(target)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"checksum": sum, "sizeBytes": size})
	case "verify":
		if r.Method != http.MethodPost { http.Error(w, "method not allowed", http.StatusMethodNotAllowed); return }
		info, err := os.Lstat(target)
		if err != nil || !info.Mode().IsRegular() { http.Error(w, "backup unavailable", http.StatusNotFound); return }
		sum, size, err := checksumFile(target)
		if err != nil { http.Error(w, "backup verification failed", http.StatusInternalServerError); return }
		writeJSON(w, map[string]any{"checksum":sum,"sizeBytes":size})
	case "download":
		if req.BackupID == "" || strings.ContainsAny(req.BackupID, "/\\\\") || strings.Contains(req.BackupID, "..") {
			http.Error(w, "invalid backup id", http.StatusBadRequest)
			return
		}
		in, err := os.Open(target)
		if err != nil {
			http.Error(w, "backup archive not found", http.StatusNotFound)
			return
		}
		defer in.Close()
		info, err := in.Stat()
		if err != nil {
			http.Error(w, "could not read backup metadata", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", fmt.Sprintf("%d", info.Size()))
		w.Header().Set("Content-Disposition", "attachment; filename="+req.BackupID+".tar.zst")
		_, _ = io.Copy(w, in)
	case "restore":
		// Stage into a sibling directory; the control plane flips the symlink
		// only after checksum verification — never silently overwrites data.
		staging := dir + ".restore-staging"
		if err := os.RemoveAll(staging); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if err := os.MkdirAll(staging, 0o750); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if err := run("tar", "-xf", target, "-C", staging); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"staged": staging})
	default:
		http.Error(w, "unknown operation", http.StatusNotFound)
	}
}

// Read only narrowly-scoped container metrics, with per-command deadlines.
func (s *AgentServer) serviceMetrics(w http.ResponseWriter, r *http.Request, id string) {
	if !regexp.MustCompile(`^[a-fA-F0-9]{24}$`).MatchString(id) { http.Error(w, "invalid service id", http.StatusBadRequest); return }
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	name := "nimbus-" + id
	raw, err := exec.CommandContext(ctx, "docker", "inspect", "--format", "{{json .State.Running}} {{.State.StartedAt}} {{json .HostConfig.PortBindings}}", name).Output()
	if err != nil { http.Error(w, "container unavailable", http.StatusNotFound); return }
	state, rest, ok := strings.Cut(strings.TrimSpace(string(raw)), " ")
	startedAt, bindings, found := strings.Cut(rest, " ")
	if !found { ok = false }
	if !ok { http.Error(w, "invalid container state", http.StatusBadGateway); return }
	var ports map[string][]struct { HostPort string `json:"HostPort"` }
	if json.Unmarshal([]byte(bindings), &ports) != nil { http.Error(w, "invalid port bindings", http.StatusBadGateway); return }
	published := []int{}
	for _, binding := range ports["25565/tcp"] { if value, err := strconv.Atoi(binding.HostPort); err == nil { published = append(published, value) } }
	result := map[string]any{"running": state == "true", "ports": published}
	if state == "true" {
		if started, err := time.Parse(time.RFC3339Nano, startedAt); err == nil && !started.IsZero() && !started.After(time.Now()) { result["uptimeSeconds"] = int64(time.Since(started).Seconds()) }
		stats, err := exec.CommandContext(ctx, "docker", "stats", "--no-stream", "--format", "{{json .}}", name).Output()
		var row struct { CPU string `json:"CPUPerc"`; Memory string `json:"MemUsage"`; Network string `json:"NetIO"`; BlockIO string `json:"BlockIO"` }
		if err == nil && json.Unmarshal(stats, &row) == nil { result["cpu"] = row.CPU; result["memory"] = row.Memory; result["network"] = row.Network; result["blockIO"] = row.BlockIO }
	}
	// GNU du does not follow symlinks by default; data size excludes the container image.
	dir := filepath.Join(s.cfg.DataDir, "services", id)
	if disk, err := exec.CommandContext(ctx, "du", "-sb", "--", dir).Output(); err == nil {
		fields := strings.Fields(string(disk))
		if len(fields) > 0 { if size, err := strconv.ParseInt(fields[0], 10, 64); err == nil { result["diskBytes"] = size } }
	}
	writeJSON(w, result)
}

// Match only the exact service and rollback containers created by this agent.
// A successful Docker listing is required; missing directories do not imply absence.
func serviceContainers(ctx context.Context, serviceID string) ([]string, error) {
	output, err := dockerWithContext(ctx, "ps", "-a", "--format", "{{.Names}}")
	if err != nil { return nil, err }
	return matchingServiceContainers(serviceID, output), nil
}

func matchingServiceContainers(serviceID, output string) []string {
	previous := regexp.MustCompile("^nimbus-prev-" + regexp.QuoteMeta(serviceID) + "-[0-9]+$")
	var names []string
	for _, line := range strings.Split(output, "\n") {
		name := strings.TrimSpace(line)
		if name == "nimbus-"+serviceID || previous.MatchString(name) { names = append(names, name) }
	}
	return names
}

func dockerWithTimeout(timeout time.Duration, args ...string) (string, error) {
    ctx, cancel := context.WithTimeout(context.Background(), timeout)
    defer cancel()
    return dockerWithContext(ctx, args...)
}

func dockerWithContext(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "docker", args...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// docker executes ONLY whitelisted docker subcommands — never arbitrary shell.
func docker(args ...string) (string, error) {
	cmd := exec.Command("docker", args...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func run(name string, args ...string) error {
	return exec.Command(name, args...).Run()
}

func checksumFile(path string) (string, int64, error) {
	in, err := os.Open(path)
	if err != nil { return "", 0, err }
	defer in.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, in)
	if err != nil { return "", 0, err }
	return base64.StdEncoding.EncodeToString(hash.Sum(nil)), size, nil
}

func reply(w http.ResponseWriter, err error, payload map[string]string) {
	if err != nil {
		payload["error"] = err.Error()
		if payload["status"] != "" {
			payload["status"] = "error"
		}
	}
	writeJSON(w, payload)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
