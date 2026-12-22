package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Only fixed, credential-free IPv4 discovery requests. Do not follow redirects
// or use environment proxies, especially for link-local instance metadata.
func discoverPublicIPv4() (string, string) {
	client := &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp4", addr)
		}},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}
	defer client.CloseIdleConnections()
	return discoverPublicIPv4With(client, "http://169.254.169.254", "https://checkip.amazonaws.com")
}

func readDiscoveryResponse(client *http.Client, req *http.Request) string {
	resp, err := client.Do(req)
	if err != nil { return "" }
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK { return "" }
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4097))
	if err != nil || len(raw) > 4096 { return "" }
	return strings.TrimSpace(string(raw))
}

func validPublicIPv4(value string) string {
	ip := net.ParseIP(value)
	if ip == nil || ip.To4() == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() { return "" }
	return ip.To4().String()
}

func discoverPublicIPv4With(client *http.Client, metadataURL, egressURL string) (string, string) {
	// IMDSv2 is authoritative for the EC2 instance's primary public address.
	// The token never leaves the metadata endpoint.
	req, err := http.NewRequest(http.MethodPut, metadataURL+"/latest/api/token", nil)
	if err == nil {
		req.Header.Set("X-aws-ec2-metadata-token-ttl-seconds", "60")
		token := readDiscoveryResponse(client, req)
		if token != "" {
			req, err = http.NewRequest(http.MethodGet, metadataURL+"/latest/meta-data/public-ipv4", nil)
			if err == nil {
				req.Header.Set("X-aws-ec2-metadata-token", token)
				if ip := validPublicIPv4(readDiscoveryResponse(client, req)); ip != "" { return ip, "aws-imdsv2" }
			}
		}
	}
	// Non-EC2 hosts and EC2 without accessible metadata: observed egress,
	// which can be different from the inbound address behind NAT.
	req, err = http.NewRequest(http.MethodGet, egressURL, nil)
	if err == nil {
		if ip := validPublicIPv4(readDiscoveryResponse(client, req)); ip != "" { return ip, "https-egress" }
	}
	return "", ""
}
