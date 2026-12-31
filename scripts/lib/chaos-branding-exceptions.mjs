/**
 * Where T3 text may stay: the copy pass leaves these lines alone and check-chaos-identity's strict
 * scan accepts them. `path` is a file, or a folder ending in "/"; `line` narrows it.
 */
export const CHAOS_BRANDING_EXCEPTIONS = [
  // Legal, attribution and upstream references.
  {
    path: "apps/server/src/persistence/Migrations.ts",
    line: /This T3 Code build does not support database migration/,
    reason:
      "Migration files stay byte-identical to upstream per the fork's native-migration invariant.",
  },
  { path: "LICENSE", reason: "Upstream's MIT license names its copyright holder." },
  {
    path: "TRADEMARK.md",
    reason: "Upstream's trademark notice lists T3 Tools' marks on purpose.",
  },
  {
    path: "README.md",
    line: /T3 Code|T3 Tools|~\/\.t3|t3code(?:-dev)?:\/\/|com\.t3tools/,
    reason:
      "The fork's attribution, trademark disclaimer, desktop/mobile scheme notes and one-way import notes.",
  },
  {
    path: "AGENTS.md",
    reason: "Contributor guide keeps upstream's name, folders and fork rules.",
  },
  {
    path: "SECURITY.md",
    line: /T3 Code|T3 Connect|t3\.codes|~\/\.t3/,
    reason: "Security audit guide names upstream's code and services.",
  },
  {
    path: "CONTRIBUTING.md",
    reason: "Upstream contribution policy names T3 Code and its trademark.",
  },
  {
    path: "packages/shared/src/chaosRelease.ts",
    line: /T3 Code/,
    reason: "Upstream release label names T3 Code and its pinned tag.",
  },
  {
    path: "docs/user/faq.md",
    line: /pingdotgg\/t3code|T3 Chat|t3\.gg|com\.t3tools/,
    reason: "Names the upstream project, blog, app store listing and separate T3 Chat product.",
  },
  {
    path: "docs/user/custom-frontends.md",
    line: /T3 Tools|t3\.codes|pingdotgg\/t3code/,
    reason: "Legal terms-of-service link, upstream liability wording and upstream fork guide link.",
  },
  {
    path: "docs/user/telemetry.md",
    line: /t3\.codes|t3\.tools/,
    reason:
      "Describes upstream telemetry ingest, privacy policy and docs endpoints; Chaos disables telemetry unless configured.",
  },
  {
    path: "docs/user/install.md",
    line: /t3\.codes|pingdotgg\/t3code|com\.t3tools/,
    reason: "Links upstream download, CLI installer, repository and Play Store listing.",
  },
  {
    path: "docs/user/t3-json.md",
    line: /https:\/\/t3\.codes\/schema\/t3\.json/,
    reason: "The t3.json JSON Schema id that editors fetch from upstream.",
  },
  {
    path: "docs/user/t3-connect-troubleshooting.md",
    line: /^#{2,3} /,
    reason:
      "Headings are the anchors clients link to (T3_CONNECT_TROUBLESHOOTING_SECTIONS), so they keep upstream's wording.",
  },
  {
    path: "docs/user/t3-connect-troubleshooting.md",
    line: /T3 Chat|t3\.chat/,
    reason: "Names the separate T3 Chat product.",
  },
  {
    path: "docs/user/t3-connect-troubleshooting.md",
    line: /pingdotgg\/t3code/,
    reason: "Links upstream's issue tracker for upstream behavior.",
  },
  {
    path: "docs/user/remote-access.md",
    line: /T3 Chat|t3\.chat/,
    reason: "Names the separate T3 Chat product.",
  },
  {
    path: "docs/user/managed-policy.md",
    line: /com\.t3tools\.t3code/,
    reason: "Managed policy keeps upstream's preference domain on purpose.",
  },
  {
    path: "docs/user/workflows.md",
    line: /pingdotgg\/t3code/,
    reason: "Links upstream's workflow skill for the fork-update instructions.",
  },

  // T3 import feature: intentionally names upstream ~/.t3/userdata and T3 Code.
  {
    path: "apps/desktop/src/app/DesktopT3Import.ts",
    line: /T3 Code|~\/\.t3/,
    reason: "One-way T3 data import names upstream's data folder and app.",
  },
  {
    path: "apps/desktop/src/app/DesktopT3ImportWorker.ts",
    line: /T3 Code|~\/\.t3/,
    reason: "One-way T3 data import names upstream's data folder and app.",
  },
  {
    path: "apps/server/src/persistence/ImportFromT3.ts",
    line: /T3 Code|~\/\.t3/,
    reason: "One-way T3 data import names upstream's data folder and app.",
  },
  {
    path: "apps/server/src/persistence/ImportFromT3Incremental.ts",
    line: /T3 Code|~\/\.t3/,
    reason: "One-way T3 data import names upstream's data folder and app.",
  },
  {
    path: "apps/web/src/components/settings/ChaosDataImportCard.tsx",
    line: /T3 Code|~\/\.t3/,
    reason: "Import card describes importing data from upstream T3 Code.",
  },
  {
    path: "apps/web/src/components/onboarding/WelcomePage.tsx",
    line: /T3 Code data|T3 Code can read/,
    reason: "Welcome page's import section names upstream T3 Code data.",
  },
  {
    path: "apps/server/src/triage/TriageService.ts",
    line: /unofficial fork of T3 Code/,
    reason: "Refusal message explains why upstream triage issue filing is disabled.",
  },
  {
    path: "apps/server/src/cli/triage.test.ts",
    line: /Chaos is an unofficial fork of T3 Code/,
    reason: "Triage refusal test pins the upstream fork disclaimer.",
  },
  {
    path: "apps/desktop/src/app/DesktopUserData.ts",
    line: /Chaos Code \((Alpha|Dev)\)/,
    reason: "Legacy Electron profile directory names must stay for migration.",
  },
  {
    path: "apps/desktop/src/app/DesktopLegacyLocalStorage.ts",
    line: /Chaos Code \((Alpha|Dev)\)/,
    reason: "Legacy Electron profile directory names must stay for migration.",
  },
  {
    path: "apps/desktop/src/app/DesktopUserData.test.ts",
    line: /Chaos Code \((Alpha|Dev)\)/,
    reason: "Test fixture for the legacy Electron profile directory name.",
  },
  {
    path: "apps/desktop/src/app/DesktopAppIdentity.test.ts",
    line: /Chaos Code/,
    reason: "Test fixture for the legacy Electron profile directory name.",
  },
  {
    path: "apps/server/src/bots/catalog/botPreamble.ts",
    line: /T3 Code/,
    reason: "Bot preamble names upstream T3 Code as the base project.",
  },
  {
    path: "apps/server/src/bots/catalog/BotCatalog.test.ts",
    line: /Chaos Code \(T3 Code\)/,
    reason: "Test pins the bot preamble's upstream attribution line.",
  },
  {
    path: "packages/shared/src/speech.test.ts",
    line: /^\s*expect\(resolved\.speechHints\)\.toEqual\(\["T3 Code"\]\);$/,
    reason: "Test pins the normalized form of its T3 Code vocabulary hint, not copy.",
  },
  {
    path: "apps/server/src/speech/SpeechService.test.ts",
    line: /^\s*\{ term: "T3 Code", aliases: \[\] \},$|^\s*"Open T3 Code and VSCode\. /,
    reason: "Custom words and expected transcript the test dictates, not copy.",
  },
  {
    path: "packages/shared/src/t3McpToolPresentation.test.ts",
    line: /^\s*"T3 Code ",$/,
    reason: "Provider prefix the presenter test strips, not copy.",
  },
  {
    path: "apps/web/src/components/settings/ChaosDataImportCard.test.tsx",
    line: /T3 Code|~\/\.t3/,
    reason: "Import card test pins upstream T3 Code copy.",
  },
  {
    path: "apps/server/src/bots/catalog/botTemplateSkills.ts",
    line: /T3's native workspace controls/,
    reason: "Bot skill template names upstream's native workspace controls.",
  },
  {
    path: "apps/server/src/bots/mcp/BotMcpService.ts",
    line: /T3's native pull request watch/,
    reason: "Bot MCP error text names upstream's native pull request watch service.",
  },

  // Internal protocols, upstream-pinned ids and compatibility.
  {
    path: "apps/server/src/provider/CodexProvider.ts",
    line: /^const CODEX_CLIENT_NAME = "T3 Code";$/,
    reason: "Codex app-server `clientInfo`; the Codex replay fixtures pin it.",
  },
  {
    path: "packages/provider-muse/src/server/sdk.ts",
    line: /clientInfo: \{ name: "t3_code", title: "T3 Code"/,
    reason: "Muse MSP `initialize` clientInfo, which the Muse replay fixtures pin.",
  },
  {
    path: "packages/contracts/src/t3ProjectFile.ts",
    line: /https:\/\/t3\.codes\/schema\/t3\.json/,
    reason: "The t3.json JSON Schema id that editors fetch from upstream.",
  },
  {
    path: "t3.json",
    line: /"https:\/\/t3\.codes\/schema\/t3\.json"/,
    reason: "The t3.json JSON Schema id that editors fetch from upstream.",
  },
  {
    path: "apps/server/testkit/ReplayRuntimeInstructions.ts",
    line: /replaceAll\("T3 Code", CHAOS_PRODUCT_NAME\)/,
    reason: "Replay fixtures recorded upstream's product name; the testkit rewrites it to Chaos.",
  },
  {
    path: "apps/server/testkit/story/ThreadCommands.ts",
    line: /pingdotgg\/t3code/,
    reason: "Story fixture uses upstream's repository name.",
  },
  {
    path: "apps/server/src/provider/ModelManifest.ts",
    line: /raw\.githubusercontent\.com\/pingdotgg\/t3code\/main\//,
    reason: "The model manifest comes from upstream on purpose; it sends no user data.",
  },
  {
    path: "apps/server/src/policy/policyTemplates.ts",
    line: /com\.t3tools\.t3code|app\.t3\.codes/,
    reason: "Managed policy keeps upstream's preference domain and hosted-app label.",
  },
  {
    path: "packages/shared/src/managedPolicyFile.ts",
    line: /com\.t3tools\.t3code/,
    reason: "Managed policy keeps upstream's preference domain on purpose.",
  },
  {
    path: "apps/desktop/src/snapShot/",
    line: /com\.t3tools\./,
    reason: "D-Bus and desktop-file names shared with the native capture helpers.",
  },
  {
    path: "native/kde-snap-shot/",
    line: /com\.t3tools\.|T3 Code/,
    reason: "D-Bus names and window title shared with the desktop app.",
  },
  {
    path: "native/hyprland-snap-shot/",
    line: /com\.t3tools\.|T3 Code/,
    reason: "Native helper names shared with the desktop app.",
  },
  {
    path: "native/browser-secret/",
    line: /T3 Code/,
    reason: "Native browser-secret helper sets upstream's application name.",
  },
  {
    path: "apps/desktop/gnome-extension/",
    line: /T3 Code|com\.t3tools\.|snap-shot@t3\.codes/,
    reason: "GNOME extension keeps upstream's D-Bus names and copy.",
  },
  {
    path: "apps/mobile/modules/",
    line: /^\s*s\.(summary|description|author)\s*=/,
    reason: "CocoaPods metadata of upstream's native modules, never shown to users.",
  },
  {
    path: "apps/mobile/modules/",
    line: /^group = 'com\.t3tools\.\w+'$|"com\.t3tools\.[\w.-]+"|com\.t3tools\.|DispatchQueue\.label/,
    reason: "Gradle groups, dispatch queue labels and intent extras of the native modules.",
  },
  {
    path: "apps/mobile/modules/",
    line: /app\.t3\.codes/,
    reason: "Native modules keep matching upstream's thread-link host for compatibility.",
  },
  {
    path: "apps/mobile/modules/t3-source-text/UPSTREAM.md",
    reason: "The vendored module's provenance note.",
  },
  {
    path: "apps/mobile/plugins/withAndroidFreshLaunchIntent.cjs",
    line: /com\.t3tools\.t3code\.(STATE_)?LAUNCH_INTENT_CONSUMED/,
    reason: "Intent extra keys shared with T3NativeControlsModule.kt.",
  },
  {
    path: "apps/mobile/app.config.ts",
    reason:
      "Upstream's Expo config for non-Chaos variants; the Chaos Dual-Track variant is pinned by check-chaos-identity.",
  },
  {
    path: "apps/web/public/.well-known/",
    line: /com\.t3tools\./,
    reason: "Upstream's app association files; Chaos app identifiers wait for store signing.",
  },
  {
    path: "apps/server/src/cloud/publicConfig.ts",
    line: /t3\.codes/,
    reason: "Hosted app URL compatibility kept alongside providerAuthReturnUrl.",
  },
  {
    path: "packages/shared/src/connectAuth.ts",
    line: /t3\.codes/,
    reason: "Hosted app default URL kept for compatibility with existing hosted links.",
  },
  {
    path: "packages/shared/src/providerAuthReturnUrl.ts",
    line: /t3\.codes/,
    reason: "Hosted app return URL compatibility kept alongside Chaos's scheme.",
  },
  {
    path: "apps/server/src/auth/McpOAuth.ts",
    line: /t3\.codes/,
    reason: "Log warning names upstream's hosted app fallback URL.",
  },
  {
    path: "apps/server/src/telemetry/AnalyticsService.ts",
    line: /t3\.codes/,
    reason: "Telemetry blocklist explicitly rejects upstream t3.codes hosts.",
  },
  {
    path: "apps/server/src/triage/triagePrompt.ts",
    reason:
      "Upstream triage prompt is kept byte-identical to .github/triage/PLAYBOOK.md and unreachable because TriageService refuses upstream filing.",
  },
  {
    path: "apps/server/stories/ThreadLifecycle.story.ts",
    line: /pingdotgg\/t3code/,
    reason: "Story fixture uses upstream's repository name.",
  },
  {
    path: "apps/server/stories/ProviderTurnStart.story.ts",
    line: /pingdotgg\/t3code/,
    reason: "Story fixture uses upstream's repository name.",
  },
  {
    path: "apps/web/src/components/clerk/",
    line: /T3 Chat|t3\.chat/,
    reason: "T3 Chat account linking: another product, named as is. Hidden by the t3Chat flag.",
  },
  {
    path: "apps/web/src/components/cloud/TunnelUsage.tsx",
    line: /T3 Chat|t3\.chat/,
    reason: "T3 Chat account linking: another product, named as is. Hidden by the t3Chat flag.",
  },
  {
    path: "apps/web/src/i18n/translations/",
    line: /T3 Chat|t3\.chat|T3 Tools/,
    reason: "T3 Chat is another product; T3 Tools is the liability-holder name in legal copy.",
  },
  {
    path: "apps/web/src/i18n/translations/",
    line: /T3 Code/,
    reason:
      "Web catalogs carry the one-way T3 Code import card's copy, which names upstream T3 Code on purpose.",
  },
  {
    path: "apps/desktop/src/i18n/translations/",
    line: /T3 Chat|t3\.chat|T3 Tools/,
    reason: "T3 Chat is another product; T3 Tools is the liability-holder name in legal copy.",
  },
  {
    path: "apps/mobile/src/i18n/translations/",
    line: /T3 Chat|t3\.chat|T3 Tools/,
    reason: "T3 Chat is another product; T3 Tools is the liability-holder name in legal copy.",
  },
  {
    path: "apps/mobile/src/i18n/translations/",
    line: /T3 (?:Code|Connect|Account|team)/,
    reason: "Mobile catalogs also carry the unshipped mobile-nitro trial port's upstream copy.",
  },
  {
    path: "packages/client-runtime/src/relay/",
    line: /T3 Chat/,
    reason: "T3 Chat account linking: another product, named as is. Hidden by the t3Chat flag.",
  },
  {
    path: "packages/contracts/src/relay.ts",
    line: /T3 Chat/,
    reason: "The relay contract follows upstream's relay, which Chaos keeps as is.",
  },
  {
    path: "packages/client-runtime/src/appStore.ts",
    line: /PLAY_STORE_PAGE|com\.t3tools/,
    reason:
      "Play Store listing still names upstream's package until Chaos ships its own store listing.",
  },
  {
    path: "packages/client-runtime/src/githubStarPrompt.ts",
    line: /pingdotgg\/t3code/,
    reason: "Upstream star prompt repository constant; the prompt is disabled in Chaos.",
  },
  {
    path: "packages/client-runtime/src/threadRowPreviewThreads.ts",
    line: /pingdotgg\/t3code|"T3"/,
    reason: "Preview fixture data uses upstream repository and monogram sample.",
  },
  {
    path: "packages/provider-acp-registry/src/server/AcpRegistrySupport.ts",
    line: /T3's managed prefix/,
    reason: "Error text names upstream's managed prefix wording.",
  },
  {
    path: "packages/provider-core/src/server/orchestrationInstructions.ts",
    line: /T3's/,
    reason: "Model-facing instructions still name upstream T3's source and tools.",
  },
  {
    path: "packages/provider-cursor/src/server/adapter.ts",
    line: /pingdotgg\/t3code/,
    reason: "Error text links upstream's provider docs.",
  },
  {
    path: "packages/source-control-github/src/server/githubStackRebase.ts",
    line: /noreply@t3\.codes/,
    reason: "Git commit author email uses upstream's noreply domain.",
  },
  {
    path: "apps/server/src/httpCors.ts",
    line: /^\s*"t3code-dev:\/\/app",$/,
    reason:
      "Exact legacy dev-slot desktop origin stays trusted for already-installed Chaos clients.",
  },
  {
    path: "apps/mobile/src/App.tsx",
    line: /^\s*"t3code(?:-dev|-preview)?:\/\/",$/,
    reason:
      "Mobile scheme prefixes (official dev-slot t3code-dev, legacy chaos-code and production t3code) stay for backward-compatible deep links.",
  },
  {
    path: "apps/mobile/src/widgets/AgentActivity.tsx",
    line: /t3code:\/\//,
    reason: "Widget notification links use the production t3code:// scheme.",
  },
  {
    path: "apps/mobile/src/widgets/AgentActivityWidget.tsx",
    line: /t3code:\/\//,
    reason: "Widget notification links use the production t3code:// scheme.",
  },
  {
    path: "apps/mobile/src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    line: /text: "T3"/,
    reason: "Sample thread-row preview fixture uses upstream's monogram.",
  },
  {
    path: "apps/web/src/components/chat/ThreadDetailsMachineLoad.tsx",
    line: />T3</,
    reason: "Disk badge still labels upstream's storage folder.",
  },
  {
    path: "apps/desktop/src/window/DesktopFrontendPages.ts",
    line: /T3 Tools|t3\.codes/,
    reason: "Legal terms link and liability wording for custom frontends.",
  },
  {
    path: "apps/web/vercel.ts",
    reason: "Upstream's Vercel hosted deployment config; Chaos does not deploy it.",
  },
  {
    path: "apps/web/vite/desktopFrontend.ts",
    line: /\[T3 Code\] Frontend fingerprint/,
    reason: "A Vite dev server log line.",
  },
  {
    path: "scripts/build-desktop-artifact.ts",
    line: /OFFICIAL_T3CODE_UPDATE_REPOSITORY|Build a desktop artifact for T3 Code\./,
    reason:
      "Maintainer build script guards upstream's update repository and prints maintainer help.",
  },
  {
    path: "scripts/generate-release-notes.ts",
    line: /T3 Code update popover/,
    reason: "A maintainer tool that release.yml does not run.",
  },
  {
    path: "scripts/seed-issue-21397.py",
    line: /~\/\.t3/,
    reason: "A maintainer repro script for upstream's data folder.",
  },
  {
    path: "apps/server/scripts/migrate-dev-db.ts",
    line: /~\/\.t3/,
    reason: "The dev database tool reads upstream's ~/.t3 seed data by design.",
  },
  {
    path: "apps/server/scripts/t3-sqlite-state.ts",
    line: /~\/\.t3/,
    reason: "The dev database tool reads upstream's ~/.t3 seed data by design.",
  },
  {
    path: "apps/server/README.md",
    reason: "Maintainer README names upstream's app.",
  },
  {
    path: "apps/mobile/README.md",
    reason: "Maintainer README names upstream's app and variants.",
  },
  {
    path: "apps/web/deps/README.md",
    reason: "Maintainer README names upstream's dependency notes.",
  },
  {
    path: "apps/mobile/deps/README.md",
    reason: "Maintainer README names upstream's forked mobile dependency notes.",
  },
  {
    path: "apps/mobile/plugins/android-baseline-prof.txt",
    reason: "Android cold-start baseline profile lists upstream ART package rules and comment.",
  },
  {
    path: "scripts/notify-discord-release.ts",
    line: /T3 Code/,
    reason: "Maintainer release notifier names upstream's product.",
  },
  {
    path: "scripts/verify-bot-real-model.mjs",
    line: /T3 Code server is ready/,
    reason: "Maintainer eval harness waits for the server ready marker.",
  },
  {
    path: "scripts/dev-fake-github.ts",
    line: /bench@t3\.codes/,
    reason: "Dev fixture commits use upstream's throwaway author email.",
  },
  {
    path: "scripts/e2e.config.ts",
    line: /com\.t3tools/,
    reason: "Maintainer mobile e2e config uses upstream's dev bundle id.",
  },
  {
    path: "scripts/metrics/",
    reason: "Benchmarks; maintainer metrics scripts use upstream's throwaway fixtures.",
  },
  {
    path: "scripts/mobile-behavior/",
    reason: "Maintainer mobile behavior tooling drives upstream's dev builds; not shipped.",
  },
  {
    path: "scripts/mobile-e2e/",
    reason: "Maintainer mobile e2e tooling drives upstream's dev builds; not shipped.",
  },
  {
    path: "scripts/mobile-native-client.ts",
    reason: "Maintainer mobile tooling drives upstream's dev builds; not shipped.",
  },
  {
    path: "scripts/mobile-showcase.ts",
    reason: "Maintainer mobile showcase tooling; not shipped.",
  },
  {
    path: "scripts/scenarios/t3-mobile.ts",
    reason: "Maintainer mobile scenario tooling uses upstream's dev bundle id.",
  },

  // Material Chaos does not ship: contributor tooling, maintainer docs, upstream's own jobs.
  {
    path: "scripts/lib/chaos-branding.mjs",
    reason: "The branding rules name what they rewrite and forbid.",
  },
  { path: "scripts/lib/chaos-branding-exceptions.mjs", reason: "This list." },
  {
    path: "scripts/check-chaos-identity.mjs",
    reason: "The identity check names the registry and exceptions it enforces.",
  },
  {
    path: "scripts/install.sh",
    reason: "Upstream's CLI installer; Chaos publishes no CLI installer (cliRelease fails closed).",
  },
  {
    path: "scripts/install.ps1",
    reason: "Upstream's CLI installer; Chaos publishes no CLI installer (cliRelease fails closed).",
  },
  {
    path: "scripts/npm-launcher/",
    reason: "Upstream's npm launcher; Chaos publishes no npm package.",
  },
  {
    path: "scripts/build-npm-launcher.ts",
    reason: "Upstream's npm launcher builder; Chaos publishes no npm package.",
  },
  {
    path: "scripts/mobile-showcase-environment.ts",
    reason: "Maintainer mobile tooling that drives upstream's dev builds; not shipped.",
  },
  {
    path: "apps/marketing/",
    reason: "Upstream's marketing site; Chaos does not deploy it.",
  },
  { path: "apps/docs/", reason: "Upstream's docs site; Chaos does not deploy it." },
  {
    path: "apps/mobile-nitro/",
    reason: "Upstream's trial Nitro port of the mobile app; Chaos neither builds nor ships it.",
  },
  {
    path: "docs/internals/",
    reason: "Maintainer docs, which name upstream's code, services and folders as upstream does.",
  },
  {
    path: "docs/operations/",
    reason: "Maintainer docs, which name upstream's code, services and folders as upstream does.",
  },
  {
    path: "docs/chaos/",
    reason: "Chaos design and architecture notes written in Chinese name T3 Code deliberately.",
  },
  {
    path: ".agents/",
    reason: "Upstream's maintainer agent skills and Chaos sync notes, used by contributors.",
  },
  {
    path: "evals/",
    reason: "Model evals that replay upstream's recorded runs; run by maintainers.",
  },
  {
    path: "skills/",
    reason: "Upstream's workflow skill, kept for the workflow-authoring eval.",
  },
  {
    path: "packaging/",
    reason: "Upstream's AUR packages; Chaos publishes none (publish-aur.yml is guarded).",
  },
  {
    path: "infra/relay/",
    reason: "Upstream's Connect relay stack; Chaos keeps it for compatibility and self-hosting.",
  },
  {
    path: "infra/state-key/",
    reason: "Upstream's Alchemy state-key stack; maintainer infrastructure only.",
  },
  {
    path: "infra/status/",
    reason: "Upstream's status page stack; Chaos does not deploy it.",
  },
  {
    path: "infra/task-cache/scripts/install-ci.ts",
    line: /GITHUB_REPOSITORY !== "pingdotgg\/t3code"/,
    reason: "Guards upstream's task-cache job to pingdotgg/t3code.",
  },
  {
    path: ".github/",
    reason: "Upstream CI, release and issue workflows guarded to upstream's repository.",
  },
  {
    path: "oxlint-plugin-t3code/rules/",
    reason: "Copy-lint allowlist names T3 product names.",
  },
  {
    path: ".env.example",
    line: /T3 Connect|t3\.codes/,
    reason: "Upstream Connect environment example.",
  },
  {
    path: ".coderabbit.config.ts",
    line: /T3 Connect/,
    reason: "Review bot configuration.",
  },
  { path: ".cursor/", reason: "Upstream's Cursor Cloud notes for contributors." },
  { path: ".devcontainer/", reason: "Upstream's dev container for contributors." },
];
