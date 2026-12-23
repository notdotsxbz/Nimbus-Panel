package main

import (
 "os"
 "path/filepath"
 "testing"
)

func TestSeedMinecraftMOTD(t *testing.T) {
 dir:=t.TempDir()
 if err:=seedMinecraftMOTD(dir); err!=nil {t.Fatal(err)}
 file:=filepath.Join(dir,"server.properties")
 got,err:=os.ReadFile(file)
 if err!=nil || string(got)!=`motd=\u00a79\u00a7l A server by \u00a7nNimbus\u00a7n`+"\n" {t.Fatalf("unexpected properties %q, %v",got,err)}
 if err:=os.WriteFile(file,[]byte("motd=My custom server\n"),0600); err!=nil {t.Fatal(err)}
 if err:=seedMinecraftMOTD(dir); err!=nil {t.Fatal(err)}
 got,err=os.ReadFile(file)
 if err!=nil || string(got)!="motd=My custom server\n" {t.Fatalf("custom MOTD overwritten: %q, %v",got,err)}
}
