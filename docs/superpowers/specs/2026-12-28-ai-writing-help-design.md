# AI writing help (bio coach and icebreakers): design

Date: 2026-12-28. The owner approved this design and chose "interests only" for icebreakers.

## Intent

Members often leave the bio empty and stop after "Hi". Help them write in their own words, without weakening the end-to-end encryption promise.

## Goals

- **Bio coach** on the sign-up bio step and in Edit Profile: two questions, then three bios (funny, sincere, short). The chosen one fills the bio box; the member edits and saves it.
- **Icebreakers** in a chat with no messages: three openers. Tapping one fills the message box.
- Text follows the language the member writes in. Openers use a language both people speak, otherwise English.

## Non-goals

- Reading, summarising or answering chat messages. Automatic sending. Photo analysis. Chat bots.

## Anti-goals (a failure even if it works)

- Chat text reaches the server or the AI provider.
- The AI invents facts about a member.
- An AI outage blocks sign-up or chat.
- Demo visitors run up an unlimited bill.

## Approaches

| Approach | Trade-off | Result |
|---|---|---|
| **Express backend calls the AI API** | Key stays on the server; reuses login and database | **Chosen** |
| App calls the AI API | The key can be extracted from the app | No |
| Model on the phone | Most private, but weak on the web and old phones | No |

For icebreakers, sending the match's bio as well was considered. It gives more personal openers, but the other person did not press the button and there is no way yet to ask existing members to accept a new policy. The owner chose interests only.

## What is sent to the provider

| Feature | Sent |
|---|---|
| Bio coach | The member's two answers, their current bio text, their interests |
| Icebreakers | Both people's interests and the codes of languages they share |

Never added: name, email, birth date, photos, city, member or match ids, messages. A member can still type personal details in their own answers, so the form says where the text goes.

## Rules

- 10 requests per member per day and 500 for the whole app per day (UTC), both configurable. Failed provider calls count, because they can cost money. Usage is not deleted with the account, so resetting a demo room does not restore the app-wide allowance.
- Bio coach: active adult account (it runs during sign-up). Icebreakers: eligible member of an active match.
- Without an API key the buttons are not shown. The offline demo never shows them. The live demo does.
- Interests an earlier app version invented are not used as facts: during sign-up, interests count only once confirmed.
- Provider output is checked: right count, length limits, no links.
- Model `claude-opus-5-6`, changeable by a setting. It requires 30-day data retention at the provider.
- The privacy policy names this use. Its version becomes `draft-2`, so new members accept the new text. Existing members are not asked again (that flow does not exist yet); the form's notice tells them.

## Left to the builder

Exact prompts, spacing and colours, following the existing screens.

## Known limits

- Demo visitors share the app-wide allowance with real members and can use it up for the day.
- The policy text still needs legal review.
