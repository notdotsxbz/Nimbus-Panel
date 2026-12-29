package main
import "testing"
func TestQuotaReportHardLimit(t *testing.T){
 if !verifyQuotaLimit("Project ID Used Soft Hard Warn/Grace\n#10000 12 0 1048576 00",10000,1){t.Fatal("expected verified hard limit")}
 if verifyQuotaLimit("#10000 1048576 0 0 00",10000,1){t.Fatal("used blocks are not hard limit")}
 if verifyQuotaLimit("#10001 0 0 1048576 00",10000,1){t.Fatal("wrong project")}
}
