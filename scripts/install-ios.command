#!/bin/zsh -f
set -eu
umask 077
cd "${0:A:h:h}"
echo 'Connect and unlock your iPhone or iPad, trust this Mac, and enable Developer Mode.'
echo 'This installs a development build of Lock In. Xcode may register the selected device with your Apple developer team.'
tmpdir=$(mktemp -d "${TMPDIR:-/tmp}/lockin-install.XXXXXXXX")
trap 'rm -rf -- "$tmpdir"' EXIT
xcrun devicectl list devices --json-output "$tmpdir/devices.json" >/dev/null
device_id=$(python3 - "$tmpdir/devices.json" <<'PY'
import json,sys
devices=[d for d in json.load(open(sys.argv[1]))['result']['devices'] if d['hardwareProperties'].get('platform')=='iOS' and d['connectionProperties'].get('tunnelState')!='unavailable' and d['connectionProperties'].get('pairingState')=='paired']
if not devices:
 sys.exit('No available iPhone or iPad. Pair it in Xcode and try again.')
for i,d in enumerate(devices):
 print(i+1,d['deviceProperties'].get('name','Device'),d['hardwareProperties'].get('marketingName',''),file=sys.stderr)
print('Enter the device number to register and install, or Return to cancel.',file=sys.stderr)
s=open('/dev/tty').readline().strip()
if not s.isnumeric() or not 1<=int(s)<=len(devices): sys.exit('Cancelled.')
d=devices[int(s)-1]
if d['deviceProperties'].get('developerModeStatus')=='disabled':
 sys.exit('Turn on Settings → Privacy & Security → Developer Mode, restart your device and try again.')
print(d['hardwareProperties']['udid'])
PY
)
xcodebuild -quiet -project ios/LockIn.xcodeproj -scheme LockIn -configuration Release -destination "platform=iOS,id=$device_id" -derivedDataPath "$tmpdir/build" -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
app="$tmpdir/build/Build/Products/Release-iphoneos/LockIn.app"
codesign --verify --deep --strict "$app"
xcrun devicectl device install app --device "$device_id" "$app"
echo 'Open Lock In on your phone and enter a new pairing code.'
