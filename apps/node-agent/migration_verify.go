package main
import(
 "context"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "fmt"
 "io"
 "net/http"
 "os"
 "path/filepath"
 "strings"
 "syscall"
 "time"
)
type manifestResult struct{Checksum string `json:"checksum"`;Entries int `json:"entries"`;Bytes int64 `json:"bytes"`}
type migrationEntry struct{Name string;Mode uint32;UID,GID uint32;Size int64;Link string}
func migrationManifest(ctx context.Context,root string)(manifestResult,error){
 var result manifestResult;hash:=sha256.New();encoder:=json.NewEncoder(hash)
 info,err:=os.Lstat(root);if os.IsNotExist(err){return result,nil};if err!=nil||!info.IsDir()||info.Mode()&os.ModeSymlink!=0{return result,fmt.Errorf("untrusted data root")}
 device:=info.Sys().(*syscall.Stat_t).Dev
 err=filepath.WalkDir(root,func(path string,d os.DirEntry,err error)error{
  if err!=nil{return err};if err=ctx.Err();err!=nil{return err}
  info,err:=d.Info();if err!=nil{return err};st:=info.Sys().(*syscall.Stat_t)
  if st.Dev!=device{return fmt.Errorf("nested filesystem requires manual migration")}
  rel,err:=filepath.Rel(root,path);if err!=nil{return err}
  if rel=="."{row:=migrationEntry{Name:".",Mode:uint32(info.Mode()),UID:st.Uid,GID:st.Gid};return encoder.Encode(row)}
  result.Entries++;if result.Entries>1000000{return fmt.Errorf("manifest entry limit")}
  row:=migrationEntry{Name:filepath.ToSlash(rel),Mode:uint32(info.Mode()),UID:st.Uid,GID:st.Gid}
  if info.Mode()&os.ModeSymlink!=0{row.Link,err=os.Readlink(path);if err!=nil{return err}}else if !info.IsDir()&&!info.Mode().IsRegular(){return fmt.Errorf("special files require manual migration")}
  if info.Mode().IsRegular(){row.Size=info.Size();if row.Size<0||row.Size>1<<50-result.Bytes{return fmt.Errorf("manifest size overflow")};result.Bytes+=row.Size}
  if err=encoder.Encode(row);err!=nil{return err}
  if row.Size>0{
   fd,err:=syscall.Open(path,syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC,0);if err!=nil{return err};file:=os.NewFile(uintptr(fd),"manifest");defer file.Close()
   before,err:=file.Stat();if err!=nil||!os.SameFile(before,info){return fmt.Errorf("file changed during verification")}
   n,err:=io.Copy(hash,io.LimitReader(managedReader{ctx:ctx,r:file},row.Size+1));if err!=nil||n!=row.Size{return fmt.Errorf("file changed during verification")}
   after,err:=file.Stat();if err!=nil||!after.ModTime().Equal(before.ModTime())||after.Size()!=before.Size(){return fmt.Errorf("file changed during verification")}
  }
  return nil
 })
 if err!=nil{return manifestResult{},err};result.Checksum=hex.EncodeToString(hash.Sum(nil));return result,nil
}
func (s *AgentServer) migrationVerify(w http.ResponseWriter,r *http.Request,id string){
 if r.Method!=http.MethodPost||!quotaService.MatchString(id){http.Error(w,"invalid migration verification",400);return}
 ctx,cancel:=context.WithTimeout(r.Context(),4*time.Minute);defer cancel()
 containers,err:=serviceContainers(ctx,id)
 if err!=nil||len(containers)>1||(len(containers)==1&&containers[0]!="nimbus-"+id){http.Error(w,"cannot verify container state or pending rollback",409);return}
 if len(containers)==1{
  out,err:=dockerWithContext(ctx,"inspect","--format","{{.State.Running}}",containers[0]);if err!=nil||strings.TrimSpace(out)!="false"{http.Error(w,"stop the service before migration",409);return}
 }
 data,err:=migrationManifest(ctx,filepath.Join(s.cfg.DataDir,"services",id));if err!=nil||data.Checksum==""{http.Error(w,"service data manifest could not be verified",409);return}
 recycle,err:=migrationManifest(ctx,filepath.Join(recycleRoot(s.cfg.DataDir),id));if err!=nil{http.Error(w,"recycle manifest could not be verified",409);return}
 writeJSON(w,map[string]any{"stopped":true,"absent":len(containers)==0,"data":data,"recycle":recycle})
}
