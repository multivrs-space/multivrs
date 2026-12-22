/** Where a developer gets credentials for each provider. */
export const PROVIDER_CONSOLE: Record<string, { href: string; name: string }> =
  {
    apple: {
      href: "https://developer.apple.com/account/resources/identifiers/list/serviceId",
      name: "Apple's developer account",
    },
    atlassian: {
      href: "https://developer.atlassian.com/console/myapps/",
      name: "Atlassian's developer console",
    },
    discord: {
      href: "https://discord.com/developers/applications",
      name: "Discord's developer portal",
    },
    dropbox: {
      href: "https://www.dropbox.com/developers/apps",
      name: "Dropbox's app console",
    },
    facebook: {
      href: "https://developers.facebook.com/apps",
      name: "Meta for Developers",
    },
    figma: {
      href: "https://www.figma.com/developers/apps",
      name: "Figma's app settings",
    },
    github: {
      href: "https://github.com/settings/developers",
      name: "GitHub's developer settings",
    },
    gitlab: {
      href: "https://gitlab.com/-/user_settings/applications",
      name: "GitLab's applications page",
    },
    google: {
      href: "https://console.cloud.google.com/apis/credentials",
      name: "Google Cloud's credentials page",
    },
    huggingface: {
      href: "https://huggingface.co/settings/connected-applications",
      name: "Hugging Face's connected apps",
    },
    kakao: {
      href: "https://developers.kakao.com/console/app",
      name: "Kakao Developers",
    },
    kick: {
      href: "https://kick.com/settings/developer",
      name: "Kick's developer settings",
    },
    line: {
      href: "https://developers.line.biz/console/",
      name: "LINE's developer console",
    },
    linear: {
      href: "https://linear.app/settings/api/applications/new",
      name: "Linear's API settings",
    },
    linkedin: {
      href: "https://www.linkedin.com/developers/apps",
      name: "LinkedIn's developer portal",
    },
    microsoft: {
      href: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
      name: "Microsoft Entra's app registrations",
    },
    naver: {
      href: "https://developers.naver.com/apps/",
      name: "Naver Developers",
    },
    notion: {
      href: "https://www.notion.so/profile/integrations",
      name: "Notion's integrations page",
    },
    paypal: {
      href: "https://developer.paypal.com/dashboard/applications/live",
      name: "PayPal's developer dashboard",
    },
    reddit: {
      href: "https://www.reddit.com/prefs/apps",
      name: "Reddit's app preferences",
    },
    roblox: {
      href: "https://create.roblox.com/dashboard/credentials",
      name: "Roblox's credentials page",
    },
    salesforce: {
      href: "https://login.salesforce.com",
      name: "Salesforce setup",
    },
    slack: { href: "https://api.slack.com/apps", name: "Slack's app page" },
    spotify: {
      href: "https://developer.spotify.com/dashboard",
      name: "Spotify's developer dashboard",
    },
    tiktok: {
      href: "https://developers.tiktok.com/apps",
      name: "TikTok for Developers",
    },
    twitch: {
      href: "https://dev.twitch.tv/console/apps",
      name: "Twitch's developer console",
    },
    vercel: {
      href: "https://vercel.com/dashboard",
      name: "your Vercel team's settings",
    },
    x: {
      href: "https://developer.x.com/en/portal/dashboard",
      name: "X's developer portal",
    },
    zoom: {
      href: "https://marketplace.zoom.us/user/build",
      name: "Zoom's app marketplace",
    },
  };

/** What to switch on there, where it isn't obvious. */
export const PROVIDER_NOTE: Record<string, string> = {
  kakao: "Turn on the nickname and email consent items there.",
  naver: "Ask for the name and email there.",
  x: "Ask for email addresses under its user authentication settings.",
  zoom: "Add the user:read:user scope there.",
};

export const OPTION_FIELD: Record<
  string,
  { label: string; hint?: string; optional?: boolean }
> = {
  key_id: { label: "Key ID" },
  team_id: { label: "Team ID" },
  tenant: {
    hint: "Your directory's ID or domain, to let in only its people. Empty lets in anyone with a Microsoft account.",
    label: "Tenant",
    optional: true,
  },
};
