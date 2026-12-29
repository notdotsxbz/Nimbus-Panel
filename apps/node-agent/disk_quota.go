package main

import (
 "context"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "os"
 "os/exec"
 "path/filepath"
 "regexp"
 "strings"
 "sync"
 "time"
)

// Quotas are opt-in on dedicated XFS storage. Never change mount options,
// format disks or silently fall back to advisory accounting.
var quotaLock sync.Mutex
var quotaService = regexp.MustCompile("^[a-f0-9]{24}$")
var quotaPath = regexp.MustCompile("^/[A-Za-z0-9_./-]+$")
type quotaMount struct { Target string `json:"target"`; FSType string `json:"fstype"`; Options string `json:"options"` }
func quotaMountFor(ctx context.Context,path string)(quotaMount,error){
 var info struct{Filesystems []quotaMount `json:"filesystems"`}
 out,err:=exec.CommandContext(ctx,"findmnt","--json","--target",path,"--output","TARGET,FSTYPE,OPTIONS").Output()
 if err!=nil||json.Unmarshal(out,&info)!=nil||len(info.Filesystems)!=1{return quotaMount{},errors.New("cannot verify quota filesystem")}
 m:=info.Filesystems[0]
 if m.FSType!="xfs"||!quotaPath.MatchString(m.Target){return quotaMount{},errors.New("dedicated XFS storage required")}
 enabled:=false;for _,opt:=range strings.Split(m.Options,","){if opt=="prjquota"||opt=="pquota"{enabled=true}}
 if !enabled{return quotaMount{},errors.New("XFS project quota enforcement not enabled")}
 return m,nil
}
type quotaRegistry struct { Projects map[string]uint32 `json:"projects"` }
func quotaProject(root,id string)(uint32,error){
 // The dedicated mount is reserved exclusively for Nimbus project IDs.
 meta:=filepath.Join(root,"quota-registry")
 if err:=privateRecycleDir(meta);err!=nil{return 0,err}
 path:=filepath.Join(meta,"projects.json")
 reg:=quotaRegistry{Projects:map[string]uint32{}}
 if file,err:=os.Open(path);err==nil{
  err=json.NewDecoder(io.LimitReader(file,8<<20)).Decode(&reg);file.Close()
  if err!=nil||reg.Projects==nil{return 0,errors.New("quota registry invalid")}
 }else if !os.IsNotExist(err){return 0,err}
 used:=map[uint32]bool{}
 for key,value:=range reg.Projects{if !quotaService.MatchString(key)||value<10000||used[value]{return 0,errors.New("quota registry collision")};used[value]=true}
 if existing:=reg.Projects[id];existing!=0{return existing,nil}
 project:=uint32(10000);for used[project]{if project==2147483647{return 0,errors.New("quota ID exhausted")};project++}
 reg.Projects[id]=project
 temp,err:=os.CreateTemp(meta,".projects-");if err!=nil{return 0,err};defer os.Remove(temp.Name());defer temp.Close()
 if err=json.NewEncoder(temp).Encode(reg);err!=nil{return 0,err};if err=temp.Sync();err!=nil{return 0,err};if err=temp.Close();err!=nil{return 0,err}
 if err=os.Rename(temp.Name(),path);err!=nil{return 0,err}
 // Persist the ID before setting it on customer data; never reuse IDs.
 dir,err:=os.Open(meta);if err!=nil{return 0,err};defer dir.Close();if err=dir.Sync();err!=nil{return 0,err}
 return project,nil
}
func executeQuota(ctx context.Context,mount string,command string)(string,error){
 out,err:=exec.CommandContext(ctx,"xfs_quota","-x","-c",command,mount).CombinedOutput()
 if err!=nil{return "",errors.New("XFS quota operation failed")};return string(out),nil
}
func verifyQuotaLimit(output string,project uint32,gb int)bool{
 // xfs_quota report -p -b -n reports block values in KiB (without -h).
 // Match numeric project row only, and its hard limit, not current use.
 for _,line:=range strings.Split(output,"\n"){
  cols:=strings.Fields(line);if len(cols)<4{continue}
  if strings.TrimPrefix(cols[0],"#")!=fmt.Sprint(project){continue}
  return cols[3]==fmt.Sprint(uint64(gb)*1024*1024)
 }
 return false
}
func (s *AgentServer) ensureDiskQuota(ctx context.Context,id,dir string,gb int)error{
 if !s.cfg.RequireDiskQuota{return nil}
 if !quotaService.MatchString(id)||gb<1||gb>100000||!quotaPath.MatchString(dir)||!quotaPath.MatchString(s.cfg.DataDir){return errors.New("invalid quota configuration")}
 quotaLock.Lock();defer quotaLock.Unlock()
 mount,err:=quotaMountFor(ctx,dir);if err!=nil{return err}
 // Dedicated mount must be the configured data root, never the host root.
 if filepath.Clean(mount.Target)!=filepath.Clean(s.cfg.DataDir)||mount.Target=="/"{return errors.New("Nimbus data root must be its own quota-enabled XFS mount")}
 info,err:=os.Lstat(dir);if err!=nil||!info.IsDir()||info.Mode()&os.ModeSymlink!=0{return errors.New("service root is not a trusted directory")}
 if err=privateRecycleDir(recycleRoot(s.cfg.DataDir));err!=nil{return err}
 bin:=filepath.Join(recycleRoot(s.cfg.DataDir),id)
 if err=privateRecycleDir(bin);err!=nil{return err}
 project,err:=quotaProject(s.cfg.DataDir,id);if err!=nil{return err}
 for _,path:=range []string{dir,bin}{
  if !quotaPath.MatchString(path){return errors.New("invalid project root")}
  if _,err=executeQuota(ctx,mount.Target,fmt.Sprintf("project -s -p %s %d",path,project));err!=nil{return err}
  // A check reporting inconsistent inodes must fail closed.
  out,err:=executeQuota(ctx,mount.Target,fmt.Sprintf("project -c -p %s %d",path,project));if err!=nil||strings.Contains(strings.ToLower(out),"not set")||strings.Contains(strings.ToLower(out),"mismatch"){return errors.New("project membership not verified")}
 }
 if _,err=executeQuota(ctx,mount.Target,fmt.Sprintf("limit -p bhard=%dg %d",gb,project));err!=nil{return err}
 report,err:=executeQuota(ctx,mount.Target,"report -p -b -n");if err!=nil||!verifyQuotaLimit(report,project,gb){return errors.New("hard limit could not be verified")}
 return nil
}
func (s *AgentServer) quotaStatus(wdir string)(bool,string){
 if !s.cfg.RequireDiskQuota{return false,"disabled"}
 ctx,cancel:=context.WithTimeout(context.Background(),3*time.Second);defer cancel()
 m,err:=quotaMountFor(ctx,wdir);if err!=nil||filepath.Clean(m.Target)!=filepath.Clean(s.cfg.DataDir)||m.Target=="/"{return false,"unavailable"}
 if _,err=exec.LookPath("xfs_quota");err!=nil{return false,"unavailable"}
 return true,"configured"
}
