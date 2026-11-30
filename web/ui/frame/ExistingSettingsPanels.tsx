import { memo } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';

// The existing settings controllers update these stable panels and fill their contents.
export const ExistingSettingsPanels = memo(function ExistingSettingsPanels({ input = true, notifications = true, usage = true, browser = true, plus = true, context = true, apiKeys = true, remote = true, setup = true }: {
  input?: boolean;
  notifications?: boolean;
  usage?: boolean;
  browser?: boolean;
  plus?: boolean;
  context?: boolean;
  apiKeys?: boolean;
  remote?: boolean;
  setup?: boolean;
}) {
  return <div className="frame-existing-settings">
    {usage && <section id="usagePanel" data-i18n-aria-label="settings.nav.usage" hidden>
      <div className="usage-screen-head">
        <h3 data-i18n="settings.nav.usage"></h3>
        <Button className="btn" id="refreshUsage" data-i18n="settings.usage.refresh"></Button>
      </div>
      <div id="usageCards" aria-live="polite"></div>
    </section>}
    {/* 委譲先の自動選択。中身は web/delegation-settings.mjs が作る */}
    <section id="delegationPanel" data-i18n-aria-label="settings.nav.delegation" hidden></section>
    {/* bot（docs/design-system.md「設定 › bot」。記憶の毎晩の整理。ページの内部名は memory のまま。中身の状態・操作は web/memory-settings.mjs。
         「会話の区切りで、記録から組み立て直す」は記憶と関係なく全会話の設定なので、自動圧縮のページにある） */}
    <section id="memoryPanel" data-i18n-aria-label="settings.nav.memory" hidden>
      <div className="rm-switch"><label className="rm-switch-label" htmlFor="botEnabled" data-i18n="settings.memory.botEnabled"></label><Button className="cx-sw" id="botEnabled" role="switch" data-i18n-aria-label="settings.memory.botEnabled" disabled></Button></div>
      <p className="mp-note" id="botEnableSaved" role="status" aria-live="polite"></p>
      <h3 id="memoryHeading" data-i18n="settings.memory.title" hidden></h3>
      <div className="mp-feature" id="memoryOptions" hidden>
        <div className="rm-switch"><label className="rm-switch-label" htmlFor="memoryAutoLearn" data-i18n="settings.memory.autoLearn"></label><Button className="cx-sw" id="memoryAutoLearn" role="switch" data-i18n-aria-label="settings.memory.autoLearn"></Button></div>
        <div className="rm-switch learn-dep"><label className="rm-switch-label" htmlFor="memoryLearnAt" data-i18n="settings.memory.learnAt"></label><Input type="time" className="mem-time" id="memoryLearnAt" data-i18n-aria-label="settings.memory.learnAt" /></div>
        <div className="mem-status" id="memoryLearnStatus" role="status" aria-live="polite"></div><div className="mem-actions" id="memoryLearnActions"></div>
        <p className="mp-note" id="memoryLearnSaved" role="status" aria-live="polite"></p>
        {/* 記憶を持つ bot ごとの入口（押すと、その bot のページの記憶の欄へ）。bot が無ければ出さない */}
      </div>
      <details id="memoryLastChanges"><summary data-i18n="settings.memory.changes.title"></summary><div id="memoryChangeList" aria-live="polite"></div></details>
      <div className="mem-bots" id="memoryBots" hidden><span data-i18n="settings.memory.bots"></span><span className="mem-bot-list" id="memoryBotsList"></span></div>
    </section>
    {apiKeys && <section id="apiKeysPanel" data-i18n-aria-label="settings.nav.apiKeys" hidden></section>}
    {setup && <section id="setupPanel" data-i18n-aria-label="settings.nav.agents">
      <div id="settingsAgentSlot">
        <div id="agentControls">
          <div id="authSec" hidden></div>
          <p id="authLive" className="visually-hidden" role="status" aria-live="polite"></p>
          <Button className="btn" id="refreshAgents" data-i18n="settings.agents.recheck"></Button>
          <p id="setupError" role="status" aria-live="polite"></p>
        </div>
      </div>
    </section>}
    {/* 全般（デスクトップ版だけ。web/resident-settings.mjs）。常駐はリモートに限らずアプリ全体の動き方（ADR 0239） */}
    <section id="generalPanel" hidden data-i18n-aria-label="settings.nav.general">
      <div id="residentSettings" hidden></div>
    </section>
    {/* バージョンと更新（docs/design-system.md「アプリの更新」）。上の枠は版と状態・主ボタン 1 つ、下に更新の設定とリリースノート */}
    <section id="updatesPanel" hidden data-i18n-aria-label="settings.nav.about">
      <div className="t-head">
        <div className="t-id">
          <p className="t-ver" id="appVersion">Pleiad</p>
          <p className="t-status" id="updateStatusRow" role="status" aria-live="polite"><span id="updateStatus" data-i18n="settings.updates.loading"></span><span className="t-last" id="updateLastChecked" hidden></span></p>
          <div className="t-bar" id="updateProgress" role="progressbar" hidden data-i18n-aria-label="settings.updates.downloadProgress"><i></i></div>
          <p className="t-note" id="updateHint" hidden></p>
        </div>
        <div className="t-acts">
          <Button className="btn btn-quiet" id="checkUpdate" hidden data-i18n="settings.updates.check"></Button>
          <Button className="btn btn-primary" id="downloadUpdate" hidden data-i18n="settings.updates.download"></Button>
          <Button className="btn btn-primary" id="installUpdate" hidden data-i18n="settings.updates.install"></Button>
          <span id="updateConfirm" hidden>
            <Button className="btn btn-quiet" id="cancelInstallUpdate" data-i18n="settings.updates.later"></Button>
            <Button className="btn btn-primary" id="confirmInstallUpdate" data-i18n="settings.updates.confirmInstall"></Button>
          </span>
        </div>
      </div>
      <p className="t-docs"><a className="md-link" href="https://pleiad.dev/docs/" target="_blank" rel="noopener noreferrer" data-i18n="settings.updates.docs"></a></p>
      <div className="t-prefs" id="updatePreferences" hidden>
        <div className="rm-mrow"><span className="rm-lbl" data-i18n="settings.updates.autoCheck"></span><Button className="cx-sw" id="updateCheckAutomatic" role="switch" aria-checked="false" data-i18n-aria-label="settings.updates.autoCheck"></Button></div>
        <div className="rm-mrow"><span className="rm-lbl" data-i18n="settings.updates.autoDownload"></span><Button className="cx-sw" id="updateAutomatic" role="switch" aria-checked="false" data-i18n-aria-label="settings.updates.autoDownload"></Button></div>
        <div className="rm-mrow"><span className="rm-lbl" data-i18n="settings.updates.beta"></span><Button className="cx-sw" id="updateBeta" role="switch" aria-checked="false" data-i18n-aria-label="settings.updates.beta"></Button></div>
      </div>
      <div className="t-sec">
        <h3 data-i18n="settings.updates.releaseNotes"></h3>
        <div id="releaseHistory"></div>
      </div>
    </section>
    <section id="appearancePanel" hidden data-i18n-aria-label="settings.nav.appearance">
      <p data-i18n="settings.appearance.theme.description"></p>
      <div className="seg sec" id="themeSeg"><Button data-theme="auto" data-i18n="settings.appearance.theme.auto"></Button><Button data-theme="light" data-i18n="settings.appearance.theme.light"></Button><Button data-theme="dark" data-i18n="settings.appearance.theme.dark"></Button></div>
      {/* 言語（docs/design-system.md「言語」）。文言は辞書から入れる（web/i18n.mjs の applyDom と client.mjs の paintLocale） */}
      <h3 data-i18n="settings.appearance.language.title"></h3>
      <p data-i18n="settings.appearance.language.description"></p>
      <div className="seg sec" id="localeSeg" role="group" data-i18n-aria-label="settings.appearance.language.title"><Button data-locale="auto"></Button><Button data-locale="ja"></Button><Button data-locale="en"></Button></div>
      <p className="locale-now" id="localeNow" role="status" aria-live="polite"></p>
    </section>
    {/* 入力（↑ の呼び出し・次のメッセージの候補）。中身は web/input-settings.mjs が作る */}
    {input && <section id="inputPanel" data-i18n-aria-label="settings.nav.input" hidden></section>}
    {context && <section id="contextPanel" data-i18n-aria-label="settings.nav.context" hidden>
      {/* 外の AI の MCP に pleiad mcp を登録する設定のコピー。ホストの画面だけ（app.cliSetup が通ったら出す。web/cli-setup.mjs、ADR 0090）。
           web/context.mjs が中を作り直すとき、外の MCP のカードの次へ移す */}
      <section className="cx-card" id="cliSetup" aria-labelledby="cliSetupTitle" hidden>
        <div className="cx-khead"><h4 id="cliSetupTitle" data-i18n="settings.updates.mcpTitle"></h4></div>
        <p className="cx-sub" data-i18n="settings.updates.mcpMigration"></p>
        <div className="acts">
          <Button className="btn btn-quiet" id="copyMcpJson" data-i18n="settings.updates.copyMcpJson"></Button>
          <Button className="btn btn-quiet" id="copyMcpClaude" data-i18n="settings.updates.copyMcpClaude"></Button>
        </div>
      </section>
    </section>}
    <section id="autoCompactionPanel" data-i18n-aria-label="settings.nav.autoCompaction" hidden>
      <div className="auto-compaction-settings">
        {/* 会話の区切りで、要約せず記録から組み立て直す（ADR 0287。「試験的な機能」から移設。記憶ではなく全会話の設定）。入っている間は、下の放置後の自動の圧縮が止まる */}
        <div className="rm-switch"><label className="rm-switch-label" htmlFor="contextRebuildEnabled" data-i18n="contextRebuild.name"></label><Button className="cx-sw" id="contextRebuildEnabled" role="switch" data-i18n-aria-label="contextRebuild.name"></Button></div>
        <p className="mp-note" id="contextRebuildNote" data-i18n="contextRebuild.description"></p>
        <p className="mp-note" id="contextRebuildSaved" role="status" aria-live="polite"></p>
        <div className="rm-switch"><label className="rm-switch-label" htmlFor="autoCompactionEnabled" data-i18n="compaction.autoEnabled"></label><Button className="cx-sw" id="autoCompactionEnabled" role="switch" data-i18n-aria-label="compaction.autoEnabled"></Button></div>
        <section className="mp-panel auto-compaction-minimum">
          <label htmlFor="autoCompactionMin" data-i18n="compaction.minSize"></label>
          <span className="rt-number-row"><Input type="number" id="autoCompactionMin" min="1" max="10000" data-i18n-aria-label="compaction.minSize" /> <span className="rt-unit" data-i18n="compaction.kTokens"></span></span>
        </section>
        <section className="mp-panel auto-compaction-minimum">
          <label htmlFor="autoCompactionDelegated" data-i18n="compaction.delegatedSize"></label>
          <span className="rt-number-row"><Input type="number" id="autoCompactionDelegated" min="0" max="1000" data-i18n-aria-label="compaction.delegatedSize" /> <span className="rt-unit" data-i18n="compaction.kTokens"></span></span>
          <p className="mp-note" data-i18n="compaction.delegatedHint"></p>
        </section>
        <section className="mp-panel auto-compaction-agents">
          <div className="auto-compaction-head"><span data-i18n="compaction.agent"></span><span data-i18n="compaction.enabled"></span><span data-i18n="compaction.delay"></span></div>
          {/* エージェントごとの行（会話を離れた後の自動の圧縮の行を持つエージェントと、自分で圧縮するエージェント）。web/client.mjs の paintAutoCompactionAgents が作る */}
          <div id="autoCompactionAgents"></div>
        </section>
        <dl className="auto-compaction-rules mp-note" id="autoCompactionRules">
          <div><dt data-i18n="compaction.ruleExcludedTitle"></dt><dd data-i18n="compaction.ruleExcluded"></dd></div>
          <div><dt data-i18n="compaction.ruleSkipTitle"></dt><dd data-i18n="compaction.ruleSkip"></dd></div>
          <div><dt data-i18n="compaction.ruleOnceTitle"></dt><dd data-i18n="compaction.ruleOnce"></dd></div>
        </dl>
        <p className="rm-state rm-strong" id="autoCompactionError" role="status"></p>
      </div>
    </section>
    {/* 中身は web/browser-settings.mjs が作る */}
    {browser && <section id="browserPanel" data-i18n-aria-label="settings.nav.browser" hidden></section>}
    {/* 中身は web/computer-settings.mjs が作る */}
    <section id="computerPanel" data-i18n-aria-label="settings.nav.computer" hidden></section>
    {/* 中身は web/notify-settings.mjs が作る */}
    {notifications && <section id="notifyPanel" data-i18n-aria-label="settings.nav.notify" hidden></section>}
    {/* 通話モード（web/voice/settings.mjs）。OpenRouter のキー・モデルと声・費用の安全弁 */}
    <section id="voicePanel" data-i18n-aria-label="settings.nav.voice" hidden></section>
    {/* 中身は web/remote.mjs が作る */}
    {remote && <section id="remotePanel" data-i18n-aria-label="settings.nav.remote" hidden></section>}
    {/* 中身は web/plus-settings.mjs が作る */}
    {plus && <section id="plusPanel" data-i18n-aria-label="settings.nav.plus" hidden></section>}
  </div>;
});
