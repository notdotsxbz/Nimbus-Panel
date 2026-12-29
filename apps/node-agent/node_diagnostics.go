package main
import("context";"net/http";"os/exec";"time";"strings";"io";"encoding/json")
func diagnosticCommand(action string)[]string{
 switch action {
 case "uptime":return []string{"uptime"}
 case "memory":return []string{"free","-h"}
 case "disk":return []string{"df","-h","--","/var/lib/nimbus"}
 case "containers":return []string{"docker","ps","-a","--filter","name=nimbus-","--format","{{.Names}} {{.State}} {{.Status}}"}
 default:return nil
 }
}
func handleNodeDiagnostics(w http.ResponseWriter,r *http.Request){
 if r.Method!=http.MethodPost{http.Error(w,"method not allowed",405);return}
 var dto struct{Action string `json:"action"`}
 if json.NewDecoder(io.LimitReader(r.Body,1024)).Decode(&dto)!=nil{http.Error(w,"invalid request",400);return}
 args:=diagnosticCommand(dto.Action);if args==nil{http.Error(w,"unsupported diagnostic",400);return}
 ctx,cancel:=context.WithTimeout(r.Context(),5*time.Second);defer cancel()
 cmd:=exec.CommandContext(ctx,args[0],args[1:]...)
 out,err:=cmd.Output();if err!=nil{http.Error(w,"diagnostic unavailable",502);return}
 if len(out)>32768{out=out[:32768]}
 writeJSON(w,map[string]any{"output":strings.TrimSpace(string(out))})
}
