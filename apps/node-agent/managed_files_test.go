package main

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagedFileOperations(t *testing.T) {
	base := filepath.Join(t.TempDir(),"service")
	if err := os.MkdirAll(filepath.Join(base,"world","empty"),0750); err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(base,"world","data.bin"),[]byte{0,1,255},0640); err != nil { t.Fatal(err) }
	call := func(method,op,source,body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method,"/files/test/"+op,strings.NewReader(body))
		rec := httptest.NewRecorder()
		handleManagedFileOperation(rec,req,base,op,source)
		return rec
	}
	expect := func(rec *httptest.ResponseRecorder, code int) {
		t.Helper()
		if rec.Code != code { t.Fatalf("status %d want %d: %s",rec.Code,code,rec.Body.String()) }
	}
	expect(call("POST","copy","/world",`{"to":"/copied"}`),200)
	data,err := os.ReadFile(filepath.Join(base,"copied","data.bin"))
	if err != nil || !bytes.Equal(data,[]byte{0,1,255}) { t.Fatalf("copy: %v %v",data,err) }
	if info,err := os.Stat(filepath.Join(base,"copied","empty")); err != nil || !info.IsDir() { t.Fatal("empty folder missing") }
	expect(call("POST","copy","/world",`{"to":"/copied"}`),409)
	expect(call("POST","move","/copied",`{"to":"/world"}`),409)
	expect(call("POST","move","/copied",`{"to":"/renamed"}`),200)
	expect(call("POST","rename","/renamed",`{"to":"/moved"}`),200)
	expect(call("POST","compress","/world",`{"to":"/world.zip"}`),200)
	archive,err := zip.OpenReader(filepath.Join(base,"world.zip"))
	if err != nil { t.Fatal(err) }; defer archive.Close()
	found := false
	for _,f := range archive.File {
		if f.Name == "world/data.bin" {
			r,e := f.Open(); if e != nil { t.Fatal(e) }
			d,e := io.ReadAll(r); r.Close()
			if e != nil || !bytes.Equal(d,[]byte{0,1,255}) { t.Fatal("invalid zip contents") }
			found = true
		}
	}
	if !found { t.Fatal("missing archive entry") }
	rec := call("GET","download","/world/data.bin","")
	expect(rec,200)
	if !bytes.Equal(rec.Body.Bytes(),[]byte{0,1,255}) { t.Fatal("binary download corrupted") }
	rec = call("GET","download","/world","")
	expect(rec,200)
	if rec.Header().Get("X-Nimbus-Archive") != "zip" { t.Fatal("missing archive header") }
	if _,err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()),int64(rec.Body.Len())); err != nil { t.Fatal(err) }
	for _,source := range []string{"/","/../other","/world/../data","/world//data","/world/./data"} {
		expect(call("POST","copy",source,`{"to":"/bad"}`),400)
	}
	expect(call("POST","copy","/world",`{"to":"/world/inside"}`),400)
	expect(call(http.MethodGet,"copy","/world",""),405)
	outside := filepath.Join(t.TempDir(),"secret")
	if err := os.WriteFile(outside,[]byte("outside"),0600); err != nil { t.Fatal(err) }
	if err := os.Symlink(outside,filepath.Join(base,"world","link")); err != nil { t.Fatal(err) }
	expect(call("GET","download","/world/link",""),400)
	expect(call("POST","compress","/world",`{"to":"/unsafe.zip"}`),400)
	if _,err := os.Stat(filepath.Join(base,"unsafe.zip")); !os.IsNotExist(err) { t.Fatal("partial output exists") }
	if err := os.Link(outside,filepath.Join(base,"hardlink")); err != nil { t.Fatal(err) }
	expect(call("GET","download","/hardlink",""),400)
	big,err := os.Create(filepath.Join(base,"large")); if err != nil { t.Fatal(err) }
	if err := big.Truncate(managedFileLimit+1); err != nil { t.Fatal(err) }; big.Close()
	expect(call("GET","download","/large",""),413)
}
