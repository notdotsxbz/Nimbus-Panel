package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDiscoverPublicIPv4PrefersIMDSv2AndFallsBack(t *testing.T) {
	for _, metadataOK := range []bool{true, false} {
		t.Run(fmt.Sprint(metadataOK), func(t *testing.T) {
			metadata := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/latest/api/token":
					if r.Method != http.MethodPut || r.Header.Get("X-aws-ec2-metadata-token-ttl-seconds") != "60" { t.Error("missing IMDSv2 token request") }
					fmt.Fprint(w, "test-token")
				case "/latest/meta-data/public-ipv4":
					if r.Header.Get("X-aws-ec2-metadata-token") != "test-token" { t.Error("missing metadata token") }
					if !metadataOK { http.NotFound(w,r); return }
					fmt.Fprint(w,"192.0.2.10\n")
				default: http.NotFound(w,r)
				}
			}))
			defer metadata.Close()
			egress := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if metadataOK { t.Error("unneeded egress lookup") }
				if r.Header.Get("X-aws-ec2-metadata-token") != "" { t.Error("metadata token leaked") }
				fmt.Fprint(w,"192.0.2.11\n")
			}))
			defer egress.Close()
			ip,source:=discoverPublicIPv4With(metadata.Client(),metadata.URL,egress.URL)
			if metadataOK && (ip!="192.0.2.10" || source!="aws-imdsv2") {t.Fatalf("unexpected metadata result %s %s",ip,source)}
			if !metadataOK && (ip!="192.0.2.11" || source!="https-egress") {t.Fatalf("unexpected egress result %s %s",ip,source)}
		})
	}
}
func TestInvalidPublicIPv4IsNotReported(t *testing.T) {
	for _,ip:=range []string{"","127.0.0.1","169.254.169.254","10.0.0.1","::1","invalid"}{
		if validPublicIPv4(ip)!="" {t.Errorf("accepted %q",ip)}
	}
}
