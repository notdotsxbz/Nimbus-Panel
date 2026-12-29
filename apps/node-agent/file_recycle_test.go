package main
import("encoding/json";"net/http/httptest";"os";"path/filepath";"strings";"testing";"time")
func TestFileRecycleRoundTrip(t *testing.T){
 data:=t.TempDir();id:=strings.Repeat("a",24);base:=filepath.Join(data,"services",id)
 if err:=os.MkdirAll(base,0750);err!=nil{t.Fatal(err)}
 name:=filepath.Join(base,"test.txt")
 if err:=os.WriteFile(name,[]byte("recover me"),0640);err!=nil{t.Fatal(err)}
 s:=NewAgentServer(&Config{DataDir:data})
 call:=func(method,op,path,body string,expected int)*httptest.ResponseRecorder{
  t.Helper();r:=httptest.NewRequest(method,"/",strings.NewReader(body));w:=httptest.NewRecorder();handleRecycle(w,r,s,id,base,op,path)
  if w.Code!=expected{t.Fatalf("%s: %d %s",op,w.Code,w.Body.String())};return w
 }
 call("POST","recycle","/../test.txt","",400)
 first:=call("POST","recycle","/test.txt","",200)
 var result struct{Entry recycleEntry `json:"entry"`};if err:=json.Unmarshal(first.Body.Bytes(),&result);err!=nil{t.Fatal(err)}
 if _,err:=os.Stat(name);!os.IsNotExist(err){t.Fatal("source still exists")}
 body:="{\"id\":\""+result.Entry.ID+"\"}"
 call("GET","recycle-list","","",200)
 if err:=os.WriteFile(name,[]byte("new"),0640);err!=nil{t.Fatal(err)}
 call("POST","recycle-restore","",body,409)
 os.Remove(name);call("POST","recycle-restore","",body,200)
 raw,err:=os.ReadFile(name);if err!=nil||string(raw)!="recover me"{t.Fatal("restored contents differ")}
 call("POST","recycle","/test.txt","",200)
 purgeRecycle(data,time.Now().Add(25*time.Hour))
 entries,err:=os.ReadDir(filepath.Join(recycleRoot(data),id));if err!=nil||len(entries)!=0{t.Fatal("expired payload not removed")}
}
func TestDiagnosticCommandsAllowlist(t *testing.T){for _,action:=range []string{"uptime","memory","disk","containers"}{if len(diagnosticCommand(action))==0{t.Fatal(action)}};if diagnosticCommand("sh -c arbitrary")!=nil{t.Fatal("arbitrary command accepted")}}
