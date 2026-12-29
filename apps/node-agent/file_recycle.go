package main

import (
 "crypto/rand"
 "encoding/hex"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "net/http"
 "os"
 "path/filepath"
 "regexp"
 "sort"
 "sync"
 "syscall"
 "time"
)

const recycleRetention = 24*time.Hour
const recycleLimit = 512
var recycleLock sync.Mutex
var recycleID = regexp.MustCompile("^[a-f0-9]{32}$")
var recycleServiceID = regexp.MustCompile("^[a-f0-9]{24}$")
type recycleEntry struct {
 ID string `json:"id"`
 Path string `json:"path"`
 DeletedAt time.Time `json:"deletedAt"`
 ExpiresAt time.Time `json:"expiresAt"`
}
func privateRecycleDir(path string) error {
 if err:=os.Mkdir(path,0700);err!=nil&&!os.IsExist(err){return err}
 info,err:=os.Lstat(path)
 if err!=nil{return err}
 if !info.IsDir()||info.Mode().Perm()!=0700||info.Sys().(*syscall.Stat_t).Uid!=uint32(os.Geteuid()){return errors.New("unsafe recycle directory")}
 return nil
}
func recycleRoot(dataDir string) string{return filepath.Join(dataDir,"file-recycle")}
func recycleRecord(dir,id string)(recycleEntry,error){
 var entry recycleEntry
 if !recycleID.MatchString(id){return entry,errors.New("invalid recycle id")}
 item:=filepath.Join(dir,id)
 info,err:=os.Lstat(item)
 if err!=nil||!info.IsDir()||info.Mode().Perm()!=0700{return entry,errors.New("invalid recycle entry")}
 file,err:=os.Open(filepath.Join(item,"metadata.json"));if err!=nil{return entry,err};defer file.Close()
 err=json.NewDecoder(io.LimitReader(file,16384)).Decode(&entry)
 if err!=nil||entry.ID!=id||entry.DeletedAt.IsZero()||!entry.ExpiresAt.Equal(entry.DeletedAt.Add(recycleRetention)){return recycleEntry{},errors.New("invalid recycle metadata")}
 if _,err=managedParts(entry.Path);err!=nil{return recycleEntry{},err}
 return entry,nil
}
func recycleList(dir string,now time.Time)([]recycleEntry,error){
 entries:=[]recycleEntry{}
 files,err:=os.ReadDir(dir);if os.IsNotExist(err){return entries,nil};if err!=nil{return nil,err}
 for _,file:=range files{
  if !file.IsDir()||!recycleID.MatchString(file.Name()){continue}
  record,err:=recycleRecord(dir,file.Name());if err!=nil{continue}
  if _,err=os.Lstat(filepath.Join(dir,record.ID,"payload"));err!=nil{continue}
  if now.Before(record.ExpiresAt){entries=append(entries,record)}
 }
 sort.Slice(entries,func(i,j int)bool{return entries[i].DeletedAt.After(entries[j].DeletedAt)})
 return entries,nil
}
func purgeRecycle(dataDir string,now time.Time){
 recycleLock.Lock();defer recycleLock.Unlock()
 root:=recycleRoot(dataDir)
 if err:=privateRecycleDir(root);err!=nil{return}
 services,err:=os.ReadDir(root);if err!=nil{return}
 for _,service:=range services{
  if !service.IsDir()||!recycleServiceID.MatchString(service.Name()){continue}
  dir:=filepath.Join(root,service.Name())
  if err:=privateRecycleDir(dir);err!=nil{continue}
  entries,err:=os.ReadDir(dir);if err!=nil{continue}
  for _,entry:=range entries{
   record,err:=recycleRecord(dir,entry.Name())
   if err==nil&&!now.Before(record.ExpiresAt){if err=os.RemoveAll(filepath.Join(dir,record.ID));err!=nil{fmt.Println("file recycle purge failed")}}
  }
 }
}
func recycleLoop(dataDir string){
 for {purgeRecycle(dataDir,time.Now());time.Sleep(time.Minute)}
}
func handleRecycle(w http.ResponseWriter,r *http.Request,s *AgentServer,serviceID,base,op,rel string){
 if (op=="recycle-list"&&r.Method!=http.MethodGet)||(op!="recycle-list"&&r.Method!=http.MethodPost){http.Error(w,"method not allowed",405);return}
 if !recycleServiceID.MatchString(serviceID){http.Error(w,"invalid service id",400);return}
 recycleLock.Lock();defer recycleLock.Unlock()
 root:=recycleRoot(s.cfg.DataDir);dir:=filepath.Join(root,serviceID)
 if err:=privateRecycleDir(root);err!=nil{managedError(w,err);return}
 if err:=privateRecycleDir(dir);err!=nil{managedError(w,err);return}
 now:=time.Now().UTC()
 if op=="recycle-list"{entries,err:=recycleList(dir,now);if err!=nil{managedError(w,err);return};writeJSON(w,map[string]any{"entries":entries});return}
 rootFD,err:=syscall.Open(base,syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC,0)
 if err!=nil{managedError(w,err);return};serviceRoot:=os.NewFile(uintptr(rootFD),"service");defer serviceRoot.Close()
 if op=="recycle"{
  parts,err:=managedParts(rel);if err!=nil{managedError(w,err);return}
  files,err:=os.ReadDir(dir);if err!=nil||len(files)>=recycleLimit{http.Error(w,"recycle bin full or unavailable",409);return}
  parent,err:=managedParent(serviceRoot,parts);if err!=nil{managedError(w,err);return};defer parent.Close()
  name:=parts[len(parts)-1];source,_,err:=managedOpen(parent,name);if err!=nil{managedError(w,err);return};source.Close()
  raw:=make([]byte,16);if _,err=rand.Read(raw);err!=nil{managedError(w,err);return}
  id:=hex.EncodeToString(raw);entry:=recycleEntry{ID:id,Path:rel,DeletedAt:now,ExpiresAt:now.Add(recycleRetention)}
  item:=filepath.Join(dir,id);if err=os.Mkdir(item,0700);err!=nil{managedError(w,err);return}
  payloadDir,err:=os.Open(item);if err!=nil{os.RemoveAll(item);managedError(w,err);return};defer payloadDir.Close()
  data,err:=json.Marshal(entry);if err==nil{err=os.WriteFile(filepath.Join(item,"metadata.json"),data,0600)}
  if err==nil{err=managedRename(parent,name,payloadDir,"payload")}
  if err!=nil{os.RemoveAll(item);managedError(w,err);return}
  writeJSON(w,map[string]any{"ok":true,"entry":entry});return
 }
 var req struct{ID string `json:"id"`}
 if err=json.NewDecoder(io.LimitReader(r.Body,4096)).Decode(&req);err!=nil||!recycleID.MatchString(req.ID){http.Error(w,"invalid recycle id",400);return}
 entry,err:=recycleRecord(dir,req.ID);if err!=nil{http.Error(w,"recycle entry not found",404);return}
 item:=filepath.Join(dir,entry.ID)
 if op=="recycle-purge"{if err=os.RemoveAll(item);err!=nil{managedError(w,err);return};writeJSON(w,map[string]any{"ok":true});return}
 if op!="recycle-restore"||!now.Before(entry.ExpiresAt){http.Error(w,"recycle entry expired",409);return}
 parts,err:=managedParts(entry.Path);if err!=nil{managedError(w,err);return}
 parent,err:=managedParent(serviceRoot,parts);if err!=nil{managedError(w,err);return};defer parent.Close()
 source,err:=os.Open(item);if err!=nil{managedError(w,err);return};defer source.Close()
 if err=managedRename(source,"payload",parent,parts[len(parts)-1]);err!=nil{managedError(w,err);return}
 // Payload was moved successfully; only remove the private metadata directory.
 if err=os.RemoveAll(item);err!=nil{fmt.Println("restored file recycle metadata cleanup failed")}
 writeJSON(w,map[string]any{"ok":true})
}
