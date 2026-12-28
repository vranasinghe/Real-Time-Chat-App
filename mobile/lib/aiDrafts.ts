// Rules that keep AI suggestions from replacing what the member wrote. No imports, so they are easy to test.

export interface BioOption { label: string; text: string }

/** The options with the current bio added as "Yours", unless it is empty or already listed. */
export function keepOwnText(options: BioOption[], bio: string): BioOption[] {
  const own = bio.trim();
  return !own || options.some(o => o.text === own) ? options : [...options, { label: "Yours", text: own }];
}

/** Openers show while the message box is empty or still holds the opener picked last. */
export const openersVisible = (text: string, picked: string) => !text.trim() || text === picked;
