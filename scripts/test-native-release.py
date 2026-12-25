#!/usr/bin/env python3
"""Offline synthetic metadata tests, no native signing/provider or store calls."""
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec=importlib.util.spec_from_file_location('native_release',Path(__file__).with_name('native-release.py'))
release=importlib.util.module_from_spec(spec);spec.loader.exec_module(release)

class NativeReleaseTests(unittest.TestCase):
    def test_monotonic(self):
        self.assertEqual(release.validate('ios','1.0.0','7','6'),('1.0.0','7'))
        self.assertEqual(release.validate('android','1.0.0','2100000000','2099999999'),('1.0.0','2100000000'))
        for platform,version,build,floor in [('ios','1.0','7','6'),('ios','01.0.0','7','6'),('ios','1.0.0','6','6'),('ios','1.0.0','5','6'),('ios','1.0.0','007','6'),('ios','1.0.0','7',''),('ios','1.0.0','10000','6'),('android','1.0.0','2100000001','7'),('ios','1.0.0','7; echo unsafe','6'),('ios','1.0.0','7','-1'),('ios','1.0.0','7','0'),('android','1.0.0','7','6')]:
            with self.subTest(platform=platform,version=version,build=build,floor=floor):
                with self.assertRaises(ValueError):release.validate(platform,version,build,floor)

    def test_archive(self):
        info={'CFBundleIdentifier':release.APP_ID,'CFBundleShortVersionString':'1.0.0','CFBundleVersion':'7','DTSDKName':'iphoneos26.2','MinimumOSVersion':'16.0'}
        self.assertEqual(release.inspect_ios(info,'1.0.0','7')['sdk'],'iphoneos26.2')
        for key,value in [('CFBundleIdentifier','wrong.example'),('CFBundleShortVersionString','0.3.1'),('CFBundleVersion','6'),('DTSDKName','iphoneos25.0'),('DTSDKName','macosx26.1')]:
            with self.subTest(key=key):
                with self.assertRaises(ValueError):release.inspect_ios({**info,key:value},'1.0.0','7')

    def test_ipa_receipt(self):
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ,{'RELEASE_VERSION':'1.0.0','RELEASE_BUILD':'7','HIGHEST_USED_BUILD':'6','GITHUB_SHA':'synthetic-commit'},clear=False):
            ipa=Path(d)/'SIMP.ipa';receipt=Path(d)/'receipt.json'
            info={'CFBundleIdentifier':release.APP_ID,'CFBundleShortVersionString':'1.0.0','CFBundleVersion':'7','DTSDKName':'iphoneos26.1'}
            with zipfile.ZipFile(ipa,'w') as z:
                z.writestr('Payload/App.app/Info.plist',plistlib.dumps(info));z.writestr('Payload/App.app/Frameworks/F.framework/Info.plist',b'nested')
            release.main(['verify-ipa','ios',str(ipa),str(receipt)])
            data=json.loads(receipt.read_text());self.assertEqual(data['build'],'7');self.assertEqual(data['sourceCommit'],'synthetic-commit');self.assertEqual(len(data['sha256']),64)
            with zipfile.ZipFile(ipa,'a') as z:z.writestr('Payload/Another.app/Info.plist',plistlib.dumps(info))
            with self.assertRaises(ValueError):release.main(['verify-ipa','ios',str(ipa),str(receipt)])

    def test_aab_manifest(self):
        with tempfile.TemporaryDirectory() as d:
            m=Path(d)/'manifest.xml';original='<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="app.simp.client" android:versionName="1.0.0" android:versionCode="8"><uses-sdk android:targetSdkVersion="36"/></manifest>'
            m.write_text(original);self.assertEqual(release.inspect_android(m,'1.0.0','8')['targetSdk'],'36')
            for bad in [original.replace('versionCode="8"','versionCode="7"'),original.replace('versionName="1.0.0"','versionName="0.3.2"'),original.replace('app.simp.client','wrong.example'),original.replace('targetSdkVersion="36"','targetSdkVersion="35"')]:
                m.write_text(bad)
                with self.assertRaises(ValueError):release.inspect_android(m,'1.0.0','8')

    def test_api_endpoint(self):
        with tempfile.TemporaryDirectory() as d:
            js=Path(d)/'index.js';js.write_text('const api="http://localhost:4000";')
            with self.assertRaises(ValueError):release.verify_web(d)
            js.write_text('const api="'+release.API+'";');release.verify_web(d)

if __name__=='__main__':unittest.main()
