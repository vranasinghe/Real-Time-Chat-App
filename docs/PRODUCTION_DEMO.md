# Private live demo

Enable `DEMO_LOGIN_ENABLED=true` on the backend. Set `CORS_ORIGIN` to the
allowed web origins. Set `PUBLIC_DEMO_WEB_URL` to the deployed Dateza web
origin when the native app needs to share a browser link. If omitted, native
uses the first valid origin in the CORS allowlist. A browser generates links
from its current origin.

1. Open **Live Demo** and start as Alex, Elena or Ivy.
2. Choose **Create second-device link** and send that link to the other device.
3. Open the link in that device's browser and choose **Join demo chat**.
4. On the first device, choose **Open live chat**. The **Demo room** button
   in chat opens the invite and reset controls again.

Alex is always one side of the room. Starting as Ivy pairs her with Alex; starting
as Alex or Elena pairs those two.

Each start allocates a private pair, a pre-matched chat and fictional Discovery
profiles. Demo activity is scoped to the room. The public invite URL puts a
random one-use code in its fragment. The backend stores only the code digest.
Creating a new link invalidates an unused older link. Redeeming a replacement
link signs out the previous guest.

The host can reset the demo from the room controls. Reset deletes the previous
room and its chat, stories, attachments and reports, revokes both credentials
and opens a fresh room. New demos expire after `DEMO_RETENTION_HOURS` (default
24, configurable from 1 to 168 hours). Access ends at expiry and the backend
removes expired rooms on startup or on its next cleanup cycle while running.
Guest devices cannot reset the room or create invite links.

Web credentials are per tab. Demo messages do not go into the persistent app
cache. Use sample information when trying the demo. Profile pictures are
preconfigured. Photo uploads inside demo chat or statuses use private media
access checks.

Private photos work in the demo too: add them under **Edit Profile**, then open the
other person's profile from the chat and choose **Share**. Only the other person in
the room can see them. They are deleted when the room is reset or expires.
