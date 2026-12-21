package main

import (
 "net/http"
 "net/http/httptest"
 "os"
 "path/filepath"
 "strings"
 "testing"
)

func TestPrepareReinstallPreservesFilesAndChecksAbsence(t *testing.T) {
 const id = "6b29282c4b7ed4883bc0811f"
 for _, recovery := range []bool{false,true} {
  t.Run(map[bool]string{false:"normal",true:"recovery container"}[recovery],func(t *testing.T){
   dir := t.TempDir()
   bin := filepath.Join(dir,"docker")
   script := `#!/bin/sh
echo "$*" >> "$DOCKER_LOG"
case "$1" in
ps) if [ ! -e "$DOCKER_LOG.removed" ]; then echo "$CONTAINER_NAME"; fi ;;
stop) exit 0 ;;
rm) touch "$DOCKER_LOG.removed" ;;
*) exit 1 ;;
esac
`
   if err:=os.WriteFile(bin,[]byte(script),0755); err!=nil {t.Fatal(err)}
   t.Setenv("PATH",dir+string(os.PathListSeparator)+os.Getenv("PATH"))
   log := filepath.Join(dir,"commands")
   t.Setenv("DOCKER_LOG",log)
   name := "nimbus-"+id
   if recovery {name="nimbus-prev-"+id+"-123"}
   t.Setenv("CONTAINER_NAME",name)
   data := filepath.Join(dir,"services",id)
   if err:=os.MkdirAll(data,0750);err!=nil {t.Fatal(err)}
   sentinel:=filepath.Join(data,"world.dat")
   if err:=os.WriteFile(sentinel,[]byte("world"),0600);err!=nil {t.Fatal(err)}
   server:=NewAgentServer(&Config{DataDir:dir,AgentToken:"test",NodeID:"node"})
   rec:=httptest.NewRecorder()
   server.handleService(rec,httptest.NewRequest(http.MethodPost,"/services/"+id+"/prepare-reinstall",nil))
   commands,_:=os.ReadFile(log)
   if recovery {
    if rec.Code!=http.StatusConflict || strings.Contains(string(commands),"rm ") {t.Fatalf("recovery must be preserved: %d %s",rec.Code,commands)}
   } else {
    if rec.Code!=http.StatusOK || !strings.Contains(rec.Body.String(),`"absenceVerified":true`) || !strings.Contains(string(commands),"stop --time 120 "+name) || !strings.Contains(string(commands),"rm "+name) {t.Fatalf("unexpected preparation: %d %s %s",rec.Code,rec.Body.String(),commands)}
   }
   if content,err:=os.ReadFile(sentinel);err!=nil||string(content)!="world"{t.Fatal("data lost")}
  })
 }
}
