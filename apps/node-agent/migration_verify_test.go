package main
import("context";"os";"path/filepath";"testing")
func TestMigrationManifestContentAndPath(t *testing.T){
 a,b:=t.TempDir(),t.TempDir()
 for _,dir:=range []string{a,b}{if err:=os.WriteFile(filepath.Join(dir,"data"),[]byte("data"),0600);err!=nil{t.Fatal(err)}}
 left,e:=migrationManifest(context.Background(),a);if e!=nil{t.Fatal(e)}
 right,e:=migrationManifest(context.Background(),b);if e!=nil||left!=right{t.Fatal("identical copies must verify",left,right,e)}
 if err:=os.WriteFile(filepath.Join(b,"data"),[]byte("DATA"),0600);err!=nil{t.Fatal(err)}
 right,e=migrationManifest(context.Background(),b);if e!=nil||left.Checksum==right.Checksum{t.Fatal("changed content must fail")}
}
