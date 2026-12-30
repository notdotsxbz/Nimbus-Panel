package main

import (
 "context"
 "encoding/json"
 "encoding/xml"
 "errors"
 "net/http"
 "os"
 "os/exec"
 "path/filepath"
 "regexp"
 "strconv"
 "strings"
 "sync"
 "syscall"
 "time"
)

var nativeLock sync.Mutex
var nativeID=regexp.MustCompile("^[a-f0-9]{24}$")
var nativeTemplate=regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$")

func nativeRun(ctx context.Context, tool string, args ...string)(string,error){
 cmd:=exec.CommandContext(ctx,tool,args...)
 cmd.Env=append(os.Environ(),"LC_ALL=C")
 out,err:=cmd.Output()
 if err!=nil{return "",errors.New("virtualization operation failed")}
 return strings.TrimSpace(string(out)),nil
}
func virsh(ctx context.Context,args ...string)(string,error){
 return nativeRun(ctx,"virsh",append([]string{"--connect","qemu:///system"},args...)...)
}
type nativeConfig struct{ dir string; max int; templates []string }
func nativeSettings()(nativeConfig,error){
 var c nativeConfig
 if os.Getenv("NIMBUS_KVM_ENABLED")!="true"{return c,errors.New("native KVM not enabled")}
 max,err:=strconv.Atoi(os.Getenv("NIMBUS_KVM_MAX_VMS"));if err!=nil||max<1||max>100{return c,errors.New("native VM limit required")}
 dir:=os.Getenv("NIMBUS_KVM_VM_DIR")
 if !filepath.IsAbs(dir)||filepath.Clean(dir)!=dir||dir=="/"{return c,errors.New("dedicated VM storage required")}
 info,err:=os.Lstat(dir);if err!=nil||!info.IsDir()||info.Mode().Perm()&0022!=0{return c,errors.New("untrusted VM storage")}
 actual,err:=filepath.EvalSymlinks(dir);if err!=nil||actual!=dir{return c,errors.New("untrusted VM storage path")}
 stat,ok:=info.Sys().(*syscall.Stat_t);if !ok||stat.Uid!=0{return c,errors.New("VM directory must be root-owned")}
 if _,err=os.Stat("/dev/kvm");err!=nil{return c,errors.New("hardware virtualization unavailable")}
 for _,tool:=range []string{"virsh","virt-clone","qemu-img"}{if _,err=exec.LookPath(tool);err!=nil{return c,errors.New("virtualization tools missing")}}
 seen:=map[string]bool{}
 for _,name:=range strings.Split(os.Getenv("NIMBUS_KVM_TEMPLATES"),","){name=strings.TrimSpace(name);if !nativeTemplate.MatchString(name)||strings.HasPrefix(name,"nimbus-vm-")||seen[name]{continue};seen[name]=true;c.templates=append(c.templates,name)}
 if len(c.templates)==0||len(c.templates)>50{return c,errors.New("approved templates required")}
 c.dir=dir;c.max=max;return c,nil
}
type nativeDomain struct{
 Type string `xml:"type,attr"`
 Devices struct{
 Disk []struct{ Type string `xml:"type,attr"`; Device string `xml:"device,attr"`; Source struct{File string `xml:"file,attr"`} `xml:"source"`; Driver struct{Type string `xml:"type,attr"`} `xml:"driver"` } `xml:"disk"`
 HostDev []struct{} `xml:"hostdev"`
 Filesystem []struct{} `xml:"filesystem"`
 Interfaces []struct{Type string `xml:"type,attr"`;Source struct{Network string `xml:"network,attr"`} `xml:"source"`} `xml:"interface"`
 } `xml:"devices"`
}
func nativeTemplateDisk(ctx context.Context,name string)(string,error){
 state,err:=virsh(ctx,"domstate",name);if err!=nil||state!="shut off"{return "",errors.New("template must be stopped")}
 config,err:=virsh(ctx,"dumpxml",name,"--inactive");if err!=nil||len(config)>1<<20{return "",errors.New("invalid template")}
 var domain nativeDomain
 if xml.Unmarshal([]byte(config),&domain)!=nil||domain.Type!="kvm"||len(domain.Devices.Disk)!=1||len(domain.Devices.HostDev)>0||len(domain.Devices.Filesystem)>0||strings.Contains(config,"commandline"){return "",errors.New("unsupported template devices")}
 for _,nic:=range domain.Devices.Interfaces{if nic.Type!="network"||nic.Source.Network!="default"{return "",errors.New("only default libvirt NAT networking is supported")}}
 disk:=domain.Devices.Disk[0]
 if disk.Type!="file"||disk.Device!="disk"||disk.Driver.Type!="qcow2"||!filepath.IsAbs(disk.Source.File){return "",errors.New("single qcow2 file required")}
 info,err:=os.Lstat(disk.Source.File);if err!=nil||!info.Mode().IsRegular(){return "",errors.New("invalid source disk")}
 return disk.Source.File,nil
}
func nativeClone(ctx context.Context,c nativeConfig,id,template string)error{
 approved:=false;for _,t:=range c.templates{if t==template{approved=true}}
 if !approved{return errors.New("unapproved template")}
 name:="nimbus-vm-"+id
 // Serialize all clone reservations within this agent and never overwrite files.
 entries,err:=os.ReadDir(c.dir);if err!=nil{return err}
 count:=0;for _,entry:=range entries{if strings.HasPrefix(entry.Name(),"nimbus-vm-"){count++}}
 if count>=c.max{return errors.New("native VM capacity reached")}
 domains,err:=virsh(ctx,"list","--all","--name");if err!=nil{return err}
 for _,domain:=range strings.Fields(domains){if domain==name{return errors.New("VM already exists")}}
 path:=filepath.Join(c.dir,name+".qcow2")
 if _,err=os.Lstat(path);!os.IsNotExist(err){return errors.New("disk already exists")}
 source,err:=nativeTemplateDisk(ctx,template);if err!=nil{return err}
 raw,err:=nativeRun(ctx,"qemu-img","info","--output=json",source);if err!=nil{return err}
 var disk struct{Format string `json:"format"`;Size uint64 `json:"virtual-size"`;Backing string `json:"backing-filename"`}
 if json.Unmarshal([]byte(raw),&disk)!=nil||disk.Format!="qcow2"||disk.Size==0||disk.Backing!=""{return errors.New("standalone qcow2 disk required")}
 var fs syscall.Statfs_t
 if syscall.Statfs(c.dir,&fs)!=nil||uint64(fs.Bavail)*uint64(fs.Bsize)<disk.Size+(1<<30){return errors.New("insufficient VM disk capacity")}
 if _,err=nativeRun(ctx,"virt-clone","--connect","qemu:///system","--original",template,"--name",name,"--file",path,"--nonsparse");err!=nil{return err}
 state,err:=virsh(ctx,"domstate",name);if err!=nil||state!="shut off"{return errors.New("clone not verified")}
 info,err:=os.Lstat(path);if err!=nil||!info.Mode().IsRegular(){return errors.New("clone disk not verified")}
 return nil
}
func(s *AgentServer)handleNativeVM(w http.ResponseWriter,r *http.Request){
 c,err:=nativeSettings();if err!=nil{http.Error(w,"native KVM unavailable",http.StatusServiceUnavailable);return}
 parts:=strings.Split(strings.Trim(r.URL.Path,"/"),"/")
 if len(parts)==2&&parts[1]=="capabilities"&&r.Method==http.MethodGet{
  ctx,cancel:=context.WithTimeout(r.Context(),8*time.Second);defer cancel()
  templates:=[]string{};for _,t:=range c.templates{if _,err:=nativeTemplateDisk(ctx,t);err==nil{templates=append(templates,t)}}
  writeJSON(w,map[string]any{"templates":templates});return
 }
 if len(parts)!=3||!nativeID.MatchString(parts[1]){http.Error(w,"invalid VM",http.StatusBadRequest);return}
 id,op:=parts[1],parts[2];name:="nimbus-vm-"+id
 if op=="clone"&&r.Method==http.MethodPost{
  var req struct{Template string `json:"template"`}
  if json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req)!=nil||!nativeTemplate.MatchString(req.Template){http.Error(w,"invalid template",http.StatusBadRequest);return}
  if !nativeLock.TryLock(){http.Error(w,"another native VM operation is running",http.StatusConflict);return};defer nativeLock.Unlock()
  ctx,cancel:=context.WithTimeout(context.Background(),8*time.Minute);defer cancel()
  if nativeClone(ctx,c,id,req.Template)!=nil{http.Error(w,"clone not confirmed; inspect node",http.StatusConflict);return}
  writeJSON(w,map[string]bool{"ready":true});return
 }
 ctx,cancel:=context.WithTimeout(r.Context(),15*time.Second);defer cancel()
 if op=="status"&&r.Method==http.MethodGet{
  state,err:=virsh(ctx,"domstate",name);if err!=nil{http.Error(w,"VM unavailable",http.StatusNotFound);return}
  if state=="shut off"{state="stopped"}
  writeJSON(w,map[string]string{"status":state});return
 }
 if r.Method!=http.MethodPost||(op!="start"&&op!="shutdown"&&op!="reboot"){http.Error(w,"unsupported operation",http.StatusBadRequest);return}
 if !nativeLock.TryLock(){http.Error(w,"another native VM operation is running",http.StatusConflict);return};defer nativeLock.Unlock()
 if _,err=virsh(ctx,op,name);err!=nil{http.Error(w,"VM request not confirmed",http.StatusConflict);return}
 writeJSON(w,map[string]bool{"accepted":true})
}
