package main
import(
 "net/http"
 "net/http/httptest"
 "testing"
)
func TestNativeKVMDisabledByDefault(t *testing.T){
 t.Setenv("NIMBUS_KVM_ENABLED","false")
 agent:=NewAgentServer(&Config{NodeID:"node",AgentToken:"test-token"})
 req:=httptest.NewRequest(http.MethodGet,"/virtual-machines/capabilities",nil)
 req.Header.Set("X-Nimbus-Node","node");req.Header.Set("Authorization","Bearer test-token")
 rec:=httptest.NewRecorder();agent.mux.ServeHTTP(rec,req)
 if rec.Code!=http.StatusServiceUnavailable{t.Fatalf("unexpected status: %d",rec.Code)}
}
func TestNativeKMAuthentication(t *testing.T){
 agent:=NewAgentServer(&Config{NodeID:"node",AgentToken:"test-token"})
 rec:=httptest.NewRecorder();agent.mux.ServeHTTP(rec,httptest.NewRequest(http.MethodGet,"/virtual-machines/capabilities",nil))
 if rec.Code!=http.StatusUnauthorized{t.Fatalf("unexpected status: %d",rec.Code)}
}
func TestNativeNamesRejectHostPaths(t *testing.T){
 for _,name:=range []string{"../root","--help","/etc/passwd","a;id","test guest"}{
  if nativeTemplate.MatchString(name)||nativeID.MatchString(name){t.Fatalf("accepted invalid name %q",name)}
 }
 if !nativeTemplate.MatchString("ubuntu-24-04")||!nativeID.MatchString("0123456789abcdef01234567"){t.Fatal("valid names rejected")}
}
