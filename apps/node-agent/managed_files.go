package main

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
	"unsafe"
)

const managedFileLimit int64 = 100 * 1024 * 1024
const managedEntryLimit = 4096
var errManagedLimit = errors.New("operation exceeds 100 MiB or 4096 entries")
var managedSlots = make(chan struct{}, 4)

func managedParts(p string) ([]string, error) {
	if len(p) < 2 || len(p) > 4096 || p[0] != '/' || !utf8.ValidString(p) {
		return nil, errors.New("invalid file path")
	}
	parts := strings.Split(p[1:], "/")
	for _, part := range parts {
		if part == "" || part == "." || part == ".." || len(part) > 255 || strings.ContainsAny(part, "\\") || strings.ContainsFunc(part, func(r rune) bool { return r < 32 || r == 127 }) {
			return nil, errors.New("invalid file path")
		}
	}
	return parts, nil
}

// Walk from a pinned service root, never following a symlink.
func managedParent(root *os.File, parts []string) (*os.File, error) {
	fd, err := syscall.Dup(int(root.Fd()))
	if err != nil { return nil, err }
	syscall.CloseOnExec(fd)
	for _, part := range parts[:len(parts)-1] {
		next, err := syscall.Openat(fd, part, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
		syscall.Close(fd)
		if err != nil { return nil, err }
		fd = next
	}
	return os.NewFile(uintptr(fd), "parent"), nil
}

func managedOpen(parent *os.File, name string) (*os.File, os.FileInfo, error) {
	fd, err := syscall.Openat(int(parent.Fd()), name, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil { return nil, nil, err }
	f := os.NewFile(uintptr(fd), name)
	info, err := f.Stat()
	if err == nil {
		if !info.IsDir() && (!info.Mode().IsRegular() || info.Sys().(*syscall.Stat_t).Nlink != 1) {
			err = errors.New("special files and hard links are not supported")
		}
	}
	if err != nil { f.Close(); return nil, nil, err }
	return f, info, nil
}

// Linux renameat2(RENAME_NOREPLACE). Fail closed on other architectures or
// filesystems without this operation, rather than replacing an existing file.
func managedRename(from *os.File, name string, to *os.File, dest string) error {
	var nr uintptr
	switch runtime.GOARCH {
	case "amd64": nr = 316
	case "arm64": nr = 276
	default: return errors.New("atomic rename unavailable")
	}
	a, err := syscall.BytePtrFromString(name)
	if err != nil { return err }
	b, err := syscall.BytePtrFromString(dest)
	if err != nil { return err }
	_, _, errno := syscall.Syscall6(nr, from.Fd(), uintptr(unsafe.Pointer(a)), to.Fd(), uintptr(unsafe.Pointer(b)), 1, 0)
	runtime.KeepAlive(a); runtime.KeepAlive(b); runtime.KeepAlive(from); runtime.KeepAlive(to)
	if errno != 0 { return errno }
	return nil
}

type managedBudget struct {
	ctx context.Context
	bytes int64
	entries int
}

type managedReader struct { ctx context.Context; r io.Reader }
func (r managedReader) Read(p []byte) (int,error) {
	if err := r.ctx.Err(); err != nil { return 0,err }
	return r.r.Read(p)
}

func (b *managedBudget) walk(f *os.File, info os.FileInfo, name string, visit func(*os.File, os.FileInfo, string) error, depth int) error {
	if err := b.ctx.Err(); err != nil { return err }
	b.entries++
	if depth > 64 || b.entries > managedEntryLimit || (!info.IsDir() && (info.Size() < 0 || info.Size() > managedFileLimit-b.bytes)) { return errManagedLimit }
	if !info.IsDir() { b.bytes += info.Size() }
	if err := visit(f, info, name); err != nil { return err }
	if !info.IsDir() { return nil }
	for {
		items, err := f.ReadDir(128)
		for _, item := range items {
			if _, e := managedParts("/"+item.Name()); e != nil { return e }
			child, childInfo, e := managedOpen(f, item.Name())
			if e != nil { return e }
			e = b.walk(child, childInfo, path.Join(name,item.Name()), visit, depth+1)
			child.Close()
			if e != nil { return e }
		}
		if err == io.EOF { return nil }
		if err != nil { return err }
	}
}

func managedCopyData(ctx context.Context, out io.Writer, f *os.File, size int64) error {
	n, err := io.Copy(out, io.LimitReader(managedReader{ctx,f}, size+1))
	if err != nil { return err }
	if n != size { return errors.New("source changed during operation") }
	return nil
}

func managedZip(b *managedBudget, out *os.File, f *os.File, info os.FileInfo, name string) error {
	z := zip.NewWriter(out)
	err := b.walk(f, info, name, func(src *os.File, i os.FileInfo, rel string) error {
		h, err := zip.FileInfoHeader(i)
		if err != nil { return err }
		h.Name = rel
		h.SetMode(i.Mode().Perm() | (i.Mode() & os.ModeDir))
		if i.IsDir() { h.Name += "/"; h.Method = zip.Store } else { h.Method = zip.Deflate }
		w, err := z.CreateHeader(h)
		if err != nil || i.IsDir() { return err }
		return managedCopyData(b.ctx,w,src,i.Size())
	},0)
	closeErr := z.Close()
	if err != nil { return err }
	if closeErr != nil { return closeErr }
	st, err := out.Stat()
	if err != nil { return err }
	if st.Size() > managedFileLimit { return errManagedLimit }
	return nil
}

func managedError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, syscall.EEXIST): http.Error(w,"destination already exists",http.StatusConflict)
	case errors.Is(err, errManagedLimit): http.Error(w,errManagedLimit.Error(),http.StatusRequestEntityTooLarge)
	case errors.Is(err, context.DeadlineExceeded): http.Error(w,"file operation timed out",http.StatusGatewayTimeout)
	default: http.Error(w,"file operation failed: check path, permissions and supported file types",http.StatusBadRequest)
	}
}

func handleManagedFileOperation(w http.ResponseWriter, r *http.Request, base, op, rel string) {
	if (op == "download" && r.Method != http.MethodGet) || (op != "download" && r.Method != http.MethodPost) {
		http.Error(w,"method not allowed",http.StatusMethodNotAllowed); return
	}
	select {
	case managedSlots <- struct{}{}: defer func(){ <-managedSlots }()
	default: http.Error(w,"node file operations busy; retry shortly",http.StatusTooManyRequests); return
	}
	parts, err := managedParts(rel)
	if err != nil { managedError(w,err); return }
	rootFD, err := syscall.Open(base,syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC,0)
	if err != nil { managedError(w,err); return }
	root := os.NewFile(uintptr(rootFD),"service"); defer root.Close()
	var owner syscall.Stat_t
	if err = syscall.Fstat(rootFD,&owner); err != nil { managedError(w,err); return }
	parent, err := managedParent(root,parts)
	if err != nil { managedError(w,err); return }; defer parent.Close()
	name := parts[len(parts)-1]
	src, info, err := managedOpen(parent,name)
	if err != nil { managedError(w,err); return }; defer src.Close()
	ctx,cancel := context.WithTimeout(r.Context(),25*time.Second); defer cancel()
	b := &managedBudget{ctx:ctx}
	if op == "download" {
		f := src
		if info.IsDir() {
			f,err = os.CreateTemp("", "nimbus-file-download-*.zip")
			if err != nil { managedError(w,err); return }
			defer os.Remove(f.Name()); defer f.Close()
			if err = managedZip(b,f,src,info,name); err != nil { managedError(w,err); return }
			if _,err = f.Seek(0,io.SeekStart); err != nil { managedError(w,err); return }
			info,err = f.Stat()
			if err != nil { managedError(w,err); return }
			w.Header().Set("X-Nimbus-Archive","zip")
		}
		if info.Size() > managedFileLimit { managedError(w,errManagedLimit); return }
		w.Header().Set("Content-Type","application/octet-stream")
		w.Header().Set("Cache-Control","private, no-store")
		w.Header().Set("Content-Length",fmt.Sprint(info.Size()))
		_,_ = io.CopyN(w,managedReader{r.Context(),f},info.Size())
		return
	}
	var req struct { To string }
	if err = json.NewDecoder(io.LimitReader(r.Body,8192)).Decode(&req); err != nil { managedError(w,err); return }
	destParts, err := managedParts(req.To)
	if err != nil || req.To == rel || strings.HasPrefix(req.To,rel+"/") || (op == "compress" && !strings.HasSuffix(strings.ToLower(req.To),".zip")) {
		managedError(w,errors.New("invalid destination")); return
	}
	destParent, err := managedParent(root,destParts)
	if err != nil { managedError(w,err); return }; defer destParent.Close()
	dest := destParts[len(destParts)-1]
	if op == "rename" || op == "move" {
		if err = managedRename(parent,name,destParent,dest); err != nil { managedError(w,err); return }
		writeJSON(w,map[string]any{"ok":true}); return
	}
	// The service root's parent is agent-controlled, never mounted inside
	// customer containers. Stage privately on that filesystem before publishing.
	stageRoot:=filepath.Dir(base)
	// If the service has a private recycle directory, it is also inside the
	// same XFS project on quota-enabled nodes. Stage here to preserve atomic rename.
	candidate:=filepath.Join(filepath.Dir(stageRoot),"file-recycle",filepath.Base(base))
	if info,e:=os.Lstat(candidate);e==nil&&info.IsDir()&&info.Mode().Perm()==0700{stageRoot=candidate}
	stage,err := os.MkdirTemp(stageRoot,".nimbus-managed-")
	if err != nil { managedError(w,err); return }; defer os.RemoveAll(stage)
	stageDir,err := os.Open(stage)
	if err != nil { managedError(w,err); return }; defer stageDir.Close()
	payload := filepath.Join(stage,"payload")
	uid,gid := int(owner.Uid),int(owner.Gid)
	if op == "copy" {
		err = b.walk(src,info,"payload",func(f *os.File,i os.FileInfo,rel string) error {
			p := filepath.Join(stage,rel)
			if i.IsDir() {
				if e := os.Mkdir(p,0750); e != nil { return e }
				return os.Chown(p,uid,gid)
			}
			out,e := os.OpenFile(p,os.O_CREATE|os.O_EXCL|os.O_WRONLY,0640)
			if e != nil { return e }
			e = managedCopyData(ctx,out,f,i.Size())
			if e == nil { e = out.Chown(uid,gid) }
			if e == nil { e = out.Chmod(0640 | (i.Mode().Perm() & 0110)) }
			closeErr := out.Close()
			if e != nil { return e }; return closeErr
		},0)
	} else if op == "compress" {
		f,e := os.OpenFile(payload,os.O_CREATE|os.O_EXCL|os.O_RDWR,0640)
		if e != nil { managedError(w,e); return }
		err = managedZip(b,f,src,info,name)
		if err == nil { err = f.Chown(uid,gid) }
		closeErr := f.Close()
		if err == nil { err = closeErr }
	} else { err = errors.New("unknown operation") }
	if err == nil { err = ctx.Err() }
	if err == nil { err = managedRename(stageDir,"payload",destParent,dest) }
	if err != nil { managedError(w,err); return }
	writeJSON(w,map[string]any{"ok":true})
}
