import React from "react";
import { LegalDocument } from "@/components/LegalDocument";

// DRAFT. Every sentence describes what the app does today; nothing promises more. To be reviewed by counsel.
const SECTIONS = [
  {
    heading: "1. What we store about you",
    body: "Your email address, name, date of birth, gender, who you are interested in, what you are looking for (if you chose to say), photos, interests, bio, height and age range (if you added them), the messages and photos you send in chats, your private photos, the statuses you post, and your likes and passes. For encrypted messages we also store your public encryption key and a backup of your private keys that is locked with your recovery code; we do not have the code. We also store your hashed password (never the password itself), one-time codes used to verify your email or reset your password, and a record of the policy versions you accepted and when.",
  },
  {
    heading: "2. How it is used",
    body: "To run Dateza: to create your account, keep it secure, show your profile to other eligible members, suggest people to you, deliver your messages and let you sign in. Your exact date of birth is used only to check that you are 18 or over and to show your age; it is not shown to others.",
  },
  {
    heading: "3. Who can see it",
    body: "Other members can see the profile details you added, your photos and your age. Only the people you are matched with can read your messages and chat photos. New messages, chat photos and notes sent with a like are end-to-end encrypted: they are locked on your device, and Dateza staff cannot read them on our servers. Messages sent before encryption was added, and any message marked “Not encrypted”, are not protected this way. We can still see who you message and when, the size of what you send, and whether it was read. If someone reports an encrypted message, their report lets us read that one message, not the rest of the chat. Chat photos and statuses disappear after 12 hours. Your private photos can be seen only by the matches you choose to share them with, until you stop sharing, unmatch, block them or remove the photo; anyone who can see a photo could take a screenshot of it. If a private photo is reported, we keep a copy for review even if you remove it. Dateza staff can access other stored data, including your profile, private photos and statuses, to operate and secure the service. Verification emails are sent through an email delivery provider. If you ask for AI help with your bio, the answers you type, your current bio and your interests are sent to our AI provider, Anthropic. If you or a match ask for conversation openers, both people's interests and the languages you share are sent. We do not add your name, email, photos or messages. Anthropic normally keeps this data for up to 30 days, and longer if it must investigate misuse or the law requires it. If you sign in with Google, Google tells us your name and verified email address.",
  },
  {
    heading: "4. Location",
    body: "Dateza does not collect or store your location at this time, and nothing in the app shows other members how far away you are.",
  },
  {
    heading: "5. Tracking and advertising",
    body: "This version of the app contains no advertising or analytics tools.",
  },
  {
    heading: "6. Security",
    body: "Passwords are stored hashed. On the web your session is kept in a cookie that scripts cannot read; in the mobile app it is kept in the device's secure storage. Your private encryption keys are kept in the device's secure storage in the mobile app, and in the browser's storage on the web until you log out. If you lose both your device and your recovery code, nobody can restore your encrypted messages. Connections use HTTPS. No system is perfectly secure.",
  },
  {
    heading: "7. Your choices and what is not available yet",
    body: "You can edit your profile and change your password in the app. Deleting your account and downloading your data are not available in the app yet; these features are being built, and retention periods will be stated here once they are decided. Until then, contact support for any request about your data.",
  },
  {
    heading: "8. Age limit",
    body: "Dateza is only for people aged 18 and over. If you enter a date of birth that shows you are younger, you cannot continue.",
  },
];

export default function PrivacyPolicyScreen() {
  return <LegalDocument title="Privacy Policy" sections={SECTIONS} />;
}
