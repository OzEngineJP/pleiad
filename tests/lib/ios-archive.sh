# 一時ディレクトリで署名・送信のコマンドを置き換え、実際の引数と後始末を記録する。
set -eu
export HOME=. RUNNER_TEMP=. IOS_TEAM_ID=TEAM IOS_BUILD_NUMBER=81 IOS_MARKETING_VERSION=1.2.3
export IOS_DISTRIBUTION_P12_BASE64=YQ== IOS_PROVISION_PROFILE_BASE64=YQ== IOS_NSE_PROVISION_PROFILE_BASE64=YQ== ASC_PRIVATE_KEY_BASE64=YQ==
export IOS_DISTRIBUTION_P12_PASSWORD=test ASC_KEY_ID=test ASC_ISSUER_ID=test GITHUB_RUN_NUMBER=99
export PATH="$PWD:$PATH"
# 絶対パスで起動されるものだけ関数で置き換える。
function /usr/libexec/PlistBuddy() { echo fixture; }
cat > security <<'SH'
#!/usr/bin/env bash
  case "$*" in
    'list-keychains -d user') echo '"original keychain"' ;;
    'list-keychains -d user -s '*) echo "$*" ;;
    'cms '*)
      # 本体（app.mobileprovision）は aps-environment=production、通知拡張（nse.mobileprovision）は <本体>.notify
      case "$*" in
        *nse.mobileprovision*) id=TEAM.example.app.notify; name='Pleiad example.app.notify'; aps='' ;;
        *) id=TEAM.example.app; name='Pleiad example.app'; aps=production ;;
      esac
      ID="$id" NAME="$name" APS="$aps" python3 -c 'import os, plistlib, sys; e = {"application-identifier": os.environ["ID"]}; os.environ["APS"] and e.update({"aps-environment": os.environ["APS"]}); plistlib.dump(dict(Name=os.environ["NAME"], Entitlements=e, ApplicationIdentifierPrefix=["TEAM"], TeamIdentifier=["TEAM"]), sys.stdout.buffer)'
      ;;
  esac
SH
cat > xcodebuild <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$@"
SH
chmod +x security xcodebuild

# Windows のチェックアウトでも改行だけを LF にそろえて全体を実行する。
source <(tr -d '\r' < "$1")
