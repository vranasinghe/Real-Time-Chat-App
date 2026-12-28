// The plain data behind the notification store, with nothing from React Native, so it can be tested in Node.

export interface NotificationPrefs {
  matches: boolean;
  messages: boolean;
  likes: boolean;
  inAppBanners: boolean;
  showMessagePreview: boolean;
  browserNotifications: boolean;
  quietMode: boolean;
}

export interface AccountNotificationState {
  prefs: NotificationPrefs;
  readIds: string[];
  dismissedIds: string[];
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  matches: true,
  messages: true,
  likes: true,
  inAppBanners: true,
  showMessagePreview: true,
  browserNotifications: false,
  quietMode: false,
};

export type ByAccount = Record<string, AccountNotificationState>;

const EMPTY_ACCOUNT: AccountNotificationState = { prefs: DEFAULT_NOTIFICATION_PREFS, readIds: [], dismissedIds: [] };

/** Screens select this from the store, so it must return the stored object itself. A new object each time never stops rendering. */
export const accountStateOf = (byAccount: ByAccount, accountId: string | undefined): AccountNotificationState =>
  (accountId ? byAccount[accountId] : undefined) ?? EMPTY_ACCOUNT;

/** Fills in whatever a version saved earlier did not have yet. */
export function completeAccounts(saved: Record<string, Partial<AccountNotificationState>> | undefined): ByAccount {
  return Object.fromEntries(Object.entries(saved ?? {}).map(([id, account]) => [id, {
    prefs: { ...DEFAULT_NOTIFICATION_PREFS, ...account.prefs },
    readIds: account.readIds ?? [],
    dismissedIds: account.dismissedIds ?? [],
  }]));
}

/** The banner, if it belongs to the member who is signed in now. It can hold message text, so nobody else may see it. */
export const bannerFor = <T extends { accountId: string }>(banner: T | null, accountId: string | undefined): T | null =>
  banner && accountId && banner.accountId === accountId ? banner : null;
