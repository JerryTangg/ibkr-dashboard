#!/bin/bash
# Static checks run with Apple Command Line Tools. A full Xcode installation adds
# a real, unsigned iPhone Simulator SDK build; syntax parsing is not a build.
set -euo pipefail

ios_dir="$(cd "$(dirname "$0")" && pwd)"
project="$ios_dir/Fomo.xcodeproj"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/fomo-project-check.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

plutil -lint "$project/project.pbxproj" "$ios_dir/Config/Info.plist"
plutil -convert json -o "$scratch/project.json" "$project/project.pbxproj"

python3 - "$ios_dir" "$scratch/project.json" <<'PY'
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import xml.etree.ElementTree as ET

root = Path(sys.argv[1])
project = json.loads(Path(sys.argv[2]).read_text())
objects = project["objects"]
assert int(project["objectVersion"]) >= 77, "Modern synchronized-group project required"
main = objects[project["rootObject"]]
assert main["isa"] == "PBXProject"
targets = [objects[key] for key in main["targets"]]
assert len(targets) == 1 and targets[0]["name"] == "Fomo"
target = targets[0]
assert target["productType"] == "com.apple.product-type.application"
groups = [objects[key] for key in target["fileSystemSynchronizedGroups"]]
assert len(groups) == 1 and groups[0]["isa"] == "PBXFileSystemSynchronizedRootGroup"
assert groups[0]["path"] == "Fomo" and not groups[0].get("exceptions"), "All app files must be included automatically"
assert (root / "Fomo").is_dir()
assert objects[target["productReference"]]["path"] == "Fomo.app"
assert {objects[key]["isa"] for key in target["buildPhases"]} == {
    "PBXSourcesBuildPhase", "PBXResourcesBuildPhase", "PBXFrameworksBuildPhase"
}

project_configs = objects[main["buildConfigurationList"]]["buildConfigurations"]
for key in project_configs:
    settings = objects[key]["buildSettings"]
    assert settings["IPHONEOS_DEPLOYMENT_TARGET"] == "17.0"
    assert settings["SDKROOT"] == "iphoneos"
for key in objects[target["buildConfigurationList"]]["buildConfigurations"]:
    settings = objects[key]["buildSettings"]
    for name, expected in {
        "PRODUCT_BUNDLE_IDENTIFIER": "dev.fomo.personal.portfolio",
        "SWIFT_VERSION": "5.0",
        "TARGETED_DEVICE_FAMILY": "1",
        "INFOPLIST_FILE": "Config/Info.plist",
        "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
        "SUPPORTS_MACCATALYST": "NO",
        "SUPPORTED_PLATFORMS": "iphoneos iphonesimulator",
    }.items():
        assert settings[name] == expected, f"Unexpected {name}"
    assert not settings.get("DEVELOPMENT_TEAM"), "Simulator must not require a development team"
    assert settings["MARKETING_VERSION"] and settings["CURRENT_PROJECT_VERSION"]

info = plistlib.loads((root / "Config/Info.plist").read_bytes())
assert info["CFBundleDisplayName"] == "Fomo"
assert "Face ID" in info["NSFaceIDUsageDescription"] and "个人" in info["NSFaceIDUsageDescription"]
assert "UILaunchScreen" in info
assert "UIUserInterfaceStyle" not in info, "System light/dark appearance must remain available"
assert "NSAppTransportSecurity" not in info, "Keep Apple's default HTTPS transport policy"
assert info["UIApplicationSceneManifest"]["UIApplicationSupportsMultipleScenes"] is False
assert info["UISupportedInterfaceOrientations"] == ["UIInterfaceOrientationPortrait"]
scheme = ET.parse(root / "Fomo.xcodeproj/xcshareddata/xcschemes/Fomo.xcscheme").getroot()
target_id = main["targets"][0]
references = scheme.findall(".//BuildableReference")
assert len(references) >= 3 and all(node.get("BlueprintIdentifier") == target_id for node in references)
assert all(node.get("ReferencedContainer") == "container:Fomo.xcodeproj" for node in references)

catalog = root / "Fomo/Assets.xcassets"
assert json.loads((catalog / "Contents.json").read_text())["info"]["version"] == 1
iconset = catalog / "AppIcon.appiconset"
images = json.loads((iconset / "Contents.json").read_text())["images"]
assert len(images) == 1 and images[0]["idiom"] == "universal" and images[0]["size"] == "1024x1024"
icon = iconset / images[0]["filename"]
dimensions = subprocess.check_output(["sips", "-g", "pixelWidth", "-g", "pixelHeight", "-g", "hasAlpha", str(icon)], text=True)
assert "pixelWidth: 1024" in dimensions and "pixelHeight: 1024" in dimensions
assert "hasAlpha: no" in dimensions, "iOS app icons must not contain an alpha channel"
print("PASS: project structure, shared scheme, app metadata, HTTPS policy and opaque 1024px AppIcon")
PY

swift_files=()
while IFS= read -r -d '' source; do
    swift_files+=("$source")
done < <(find "$ios_dir/Fomo" -name '*.swift' -type f -print0)
if [ "${#swift_files[@]}" -eq 0 ]; then
    echo "FAIL: no app Swift sources found" >&2
    exit 1
fi
xcrun swiftc -frontend -parse -swift-version 5 "${swift_files[@]}"
echo "PASS: Swift 5 syntax parse (${#swift_files[@]} app files; not SDK type checking)"

if xcrun --sdk iphonesimulator --show-sdk-path >/dev/null 2>&1 && xcrun --find actool >/dev/null 2>&1; then
    xcodebuild -version
    xcodebuild -project "$project" -scheme Fomo -configuration Debug \
        -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
        -derivedDataPath "$scratch/DerivedData" \
        CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
    echo "PASS: unsigned iPhone Simulator SDK build, including asset catalog compilation"
else
    echo "NOT RUN: iPhone Simulator SDK build and actool asset compilation require full Xcode."
    echo "Command Line Tools static validation passed; app build and device execution remain unverified."
fi
