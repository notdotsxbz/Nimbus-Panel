package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"
	"regexp"
	"strings"
	"time"
)

// enrollmentClaims mirrors the JWT the Control Plane signs with the shared secret.
type enrollmentClaims struct {
	NodeID string `json:"nid"`
	JTI    string `json:"jti"`
	Exp    int64  `json:"exp"`
}

func decodeEnrollmentToken(token string) (*enrollmentClaims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, fmt.Errorf("malformed enrollment token")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, err
	}
	claims := &enrollmentClaims{}
	if err := json.Unmarshal(payload, claims); err != nil {
		return nil, err
	}
	if claims.Exp != 0 && time.Now().Unix() > claims.Exp {
		return nil, fmt.Errorf("enrollment token expired")
	}
	return claims, nil
}

type heartbeat struct {
	CPUPercent        float64 `json:"cpuPercent"`
	RAMUsedBytes      uint64  `json:"ramUsedBytes"`
	RAMTotalBytes     uint64  `json:"ramTotalBytes"`
	DiskUsedBytes     uint64  `json:"diskUsedBytes"`
	DiskTotalBytes    uint64  `json:"diskTotalBytes"`
	ContainersRunning int     `json:"containersRunning"`
	UptimeSeconds     uint64  `json:"uptimeSeconds"`
	AgentVersion      string  `json:"agentVersion"`
	OS                string  `json:"os,omitempty"`
	OSVersion         string  `json:"osVersion,omitempty"`
	Architecture      string  `json:"architecture,omitempty"`
	PublicIPv4        string  `json:"publicIpv4,omitempty"`
	PublicIPSource    string  `json:"publicIpSource,omitempty"`
	ServiceRuntime *map[string]string `json:"serviceRuntime,omitempty"`
	ServiceRuntimeComplete bool `json:"serviceRuntimeComplete,omitempty"`
}

var agentVersion = "1.1.0" // upgrade-node.sh injects the reviewed Git commit at build time

func parseOSRelease(raw []byte) (string, string) {
	var id, version string
	for _, line := range strings.Split(string(raw), "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		value = strings.Trim(strings.TrimSpace(value), "\"'")
		switch key {
		case "ID":
			id = strings.ToLower(value)
		case "VERSION_ID":
			version = value
		}
	}
	return id, version
}

func collectHeartbeat() (*heartbeat, error) {
	hb := &heartbeat{AgentVersion: agentVersion, UptimeSeconds: uptimeSeconds(), Architecture: runtime.GOARCH}
	if raw, err := os.ReadFile("/etc/os-release"); err == nil {
		hb.OS, hb.OSVersion = parseOSRelease(raw)
	}

	// Memory
	if mem, err := os.ReadFile("/proc/meminfo"); err == nil {
		var total, avail uint64
		for _, line := range strings.Split(string(mem), "\n") {
			f := strings.Fields(line)
			if len(f) < 2 {
				continue
			}
			switch f[0] {
			case "MemTotal:":
				fmt.Sscanf(f[1], "%d", &total)
			case "MemAvailable:":
				fmt.Sscanf(f[1], "%d", &avail)
			}
		}
		hb.RAMTotalBytes = total * 1024
		hb.RAMUsedBytes = (total - avail) * 1024
	}

	// Disk
	if st, err := os.Stat("/var/lib/nimbus"); err == nil {
		_ = st
		if usage := statfsUsage("/var/lib/nimbus"); usage != nil {
			hb.DiskUsedBytes = usage.used
			hb.DiskTotalBytes = usage.total
		}
	}

	// CPU
	if load, err := os.ReadFile("/proc/loadavg"); err == nil {
		var l1 float64
		fmt.Sscanf(string(load), "%f", &l1)
		hb.CPUPercent = l1 / float64(runtime.NumCPU()) * 100
	}

	// A successful Docker listing is authoritative, including an empty list.
	// An unavailable engine produces no inventory, never a false "stopped".
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if out, err := dockerWithContext(ctx, "ps", "-a", "--filter", "name=nimbus-", "--format", "{{.Names}}\t{{.State}}\t{{.Status}}"); err == nil {
		states := parseServiceRuntime(out)
		hb.ServiceRuntime = &states
		hb.ServiceRuntimeComplete = true
		for _, state := range states {
			if state == "healthy" || state == "running" || state == "unhealthy" || state == "starting" { hb.ContainersRunning++ }
		}
	}
	return hb, nil
}

func nonEmptyLines(s string) []string {
	var out []string
	for _, l := range strings.Split(strings.TrimSpace(s), "\n") {
		if strings.TrimSpace(l) != "" {
			out = append(out, l)
		}
	}
	return out
}

var bootTime = time.Now()

func uptimeSeconds() uint64 { return uint64(time.Since(bootTime).Seconds()) }

func execCommand(name string, args ...string) (string, error) {
	// lightweight wrapper; exec.Command is imported here to keep server.go focused
	cmd := command(name, args...)
	out, err := cmd.Output()
	return string(out), err
}

var _ io.Writer = io.Discard // keep io import for potential streaming use

var serviceRuntimeName = regexp.MustCompile("^nimbus-([a-fA-F0-9]{24})$")

// Ignore recovery/rollback containers and unrelated workloads.
func parseServiceRuntime(output string) map[string]string {
	result := make(map[string]string)
	for _, line := range strings.Split(output, "\n") {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) != 3 { continue }
		match := serviceRuntimeName.FindStringSubmatch(parts[0])
		if match == nil { continue }
		state := "unknown"
		switch parts[1] {
		case "running":
			state = "running"
			switch {
			case strings.Contains(parts[2], "(unhealthy)"): state = "unhealthy"
			case strings.Contains(parts[2], "(health: starting)"): state = "starting"
			case strings.Contains(parts[2], "(healthy)"): state = "healthy"
			}
		case "exited", "dead", "created": state = "stopped"
		case "restarting": state = "starting"
		case "paused": state = "paused"
		}
		result[strings.ToLower(match[1])] = state
	}
	return result
}
