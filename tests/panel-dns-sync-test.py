import importlib.util
import pathlib
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("ddns", pathlib.Path(__file__).parents[1] / "installer/panel-dns-sync.py")
ddns = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ddns)

CONFIG = {"zone_id": "a"*32, "record_id":"b"*32, "hostname":"panel.example.com", "token":"token-test-123456"}
RECORD = {"id": "b"*32, "name":"panel.example.com","type":"A","content":"1.2.3.4","proxied":True,"ttl":1}

class PanelDnsTest(unittest.TestCase):
    def test_patch_only_content(self):
        with patch.object(ddns, "ec2_ip", return_value="2.3.4.5"), patch.object(ddns,"cloudflare",side_effect=[[RECORD],{**RECORD,"content":"2.3.4.5"}]) as cf:
            self.assertTrue(ddns.sync(CONFIG))
            self.assertEqual(cf.call_args.args, (CONFIG, "/"+"b"*32,"PATCH",{"content":"2.3.4.5"}))
    def test_unchanged_no_patch(self):
        with patch.object(ddns,"ec2_ip",return_value="1.2.3.4"),patch.object(ddns,"cloudflare",return_value=[RECORD]) as cf:
            self.assertFalse(ddns.sync(CONFIG))
            self.assertEqual(cf.call_count,1)
    def test_ambiguous_or_changed_record_no_patch(self):
        for records in [[],[RECORD,RECORD],[{**RECORD,"id":"c"*32}],[{**RECORD,"type":"CNAME"}]]:
            with patch.object(ddns,"ec2_ip",return_value="2.3.4.5"),patch.object(ddns,"cloudflare",return_value=records) as cf:
                with self.assertRaises(ddns.SyncError): ddns.sync(CONFIG)
                self.assertEqual(cf.call_count,1)
    def test_metadata_requires_imdsv2_and_public_ip(self):
        with patch.object(ddns,"request",side_effect=[b"token",b"10.0.0.2"]) as req:
            with self.assertRaises(ddns.SyncError): ddns.ec2_ip()
            self.assertEqual(req.call_args_list[0].args[1],"PUT")
            self.assertEqual(req.call_args_list[1].kwargs["headers"],{"X-aws-ec2-metadata-token":"token"})
    def test_metadata_failure_does_not_touch_dns(self):
        with patch.object(ddns,"ec2_ip",side_effect=ddns.SyncError("metadata unavailable")),patch.object(ddns,"cloudflare") as cf:
            with self.assertRaises(ddns.SyncError): ddns.sync(CONFIG)
            cf.assert_not_called()

if __name__ == "__main__":
    unittest.main()
