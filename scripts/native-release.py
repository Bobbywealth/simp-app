#!/usr/bin/env python3
"""Offline input, artifact metadata and receipt verification for native releases."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

API = 'https://simp-backend-b8nz.onrender.com'
APP_ID = 'app.simp.client'
ANDROID_NS = '{http://schemas.android.com/apk/res/android}'


def validate(platform, version, build, floor):
    if platform not in ('ios', 'android'):
        raise ValueError('Unknown release platform')
    if not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', version):
        raise ValueError('Choose a three-part numeric marketing version (e.g. 1.0.0)')
    limit = 9999 if platform == 'ios' else 2100000000
    # Observed previous signed artifacts only establish a lower bound, not store state.
    minimum_known = 6 if platform == 'ios' else 7
    if not re.fullmatch(r'[1-9][0-9]*', build) or not re.fullmatch(r'0|[1-9][0-9]*', floor):
        raise ValueError('Build and highest used build must be explicit whole numbers')
    if len(build) > len(str(limit)) or len(floor) > len(str(limit)) or not minimum_known <= int(floor) < int(build) <= limit:
        raise ValueError(f'Highest used build must be at least {minimum_known}; candidate must exceed that verified floor and be <= {limit}')
    return version, build


def inspect_ios(info, version, build):
    if info.get('CFBundleIdentifier') != APP_ID or info.get('CFBundleShortVersionString') != version or str(info.get('CFBundleVersion')) != build:
        raise ValueError('iOS archive/export identity or version differs from selected release')
    sdk = info.get('DTSDKName', '')
    if not re.fullmatch(r'iphoneos[0-9]+(?:\.[0-9]+)*', sdk) or int(sdk.removeprefix('iphoneos').split('.')[0]) < 26:
        raise ValueError('iOS SDK is missing or below release floor')
    return {'sdk': sdk, 'minimumOS': info.get('MinimumOSVersion')}


def inspect_android(manifest, version, build):
    doc = ET.parse(manifest).getroot()
    if doc.tag != 'manifest' or doc.get('package') != APP_ID or doc.get(ANDROID_NS+'versionName') != version or doc.get(ANDROID_NS+'versionCode') != build:
        raise ValueError('Android AAB base manifest identity or version differs from selected release')
    sdk = doc.find('uses-sdk')
    target = sdk.get(ANDROID_NS+'targetSdkVersion') if sdk is not None else None
    if target is None or not target.isdigit() or int(target) < 36:
        raise ValueError('Android target SDK missing or below release floor')
    return {'targetSdk': target}


def verify_web(path):
    if not any(API.encode() in file.read_bytes() for file in Path(path).rglob('*.js')):
        raise ValueError('Expected production API host not found in generated JS bundle')


def receipt(platform, artifact, version, build, details, path):
    digest = hashlib.sha256()
    with Path(artifact).open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''): digest.update(chunk)
    data = {'platform': platform, 'bundleId': APP_ID, 'version': version, 'build': build,
            'sourceCommit': os.environ.get('GITHUB_SHA'), 'runId': os.environ.get('GITHUB_RUN_ID'),
            'runAttempt': os.environ.get('GITHUB_RUN_ATTEMPT'), 'apiBaseUrl': API,
            'artifact': Path(artifact).name, 'sha256': digest.hexdigest(), **details}
    Path(path).write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(data))


def main(args):
    command, platform = args[:2]
    version, build = validate(platform, os.environ['RELEASE_VERSION'], os.environ['RELEASE_BUILD'], os.environ['HIGHEST_USED_BUILD'])
    if command == 'validate':
        print(f'Selected {platform} version {version}, build {build}')
    elif command == 'verify-web':
        verify_web(args[2])
    elif command == 'verify-archive' and platform == 'ios':
        with Path(args[2]).open('rb') as f:
            print(inspect_ios(plistlib.load(f), version, build))
    elif command == 'verify-ipa' and platform == 'ios':
        with zipfile.ZipFile(args[2]) as z:
            names = [n for n in z.namelist() if re.fullmatch(r'Payload/[^/]+\.app/Info\.plist', n)]
            if len(names) != 1:
                raise ValueError('Expected exactly one top-level IPA application')
            details = inspect_ios(plistlib.loads(z.read(names[0])), version, build)
        receipt(platform, args[2], version, build, details, args[3])
    elif command == 'verify-aab' and platform == 'android':
        receipt(platform, args[2], version, build, inspect_android(args[3], version, build), args[4])
    else:
        raise ValueError('Unsupported release verification command')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (ValueError, KeyError, IndexError, OSError, zipfile.BadZipFile, plistlib.InvalidFileException, ET.ParseError) as exc:
        sys.exit(f'Release validation failed: {exc}')
