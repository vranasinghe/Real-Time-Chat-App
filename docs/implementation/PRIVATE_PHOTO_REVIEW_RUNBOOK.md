# Private photo reports: operator runbook

Members can report a private photo that a match shared with them. Reports are only stored: **nobody is notified**, so an authorized operator has to run these queries regularly. Look at a photo only to review a report about it.

**Use the staff dashboard (`admin/`) to read and close reports.** It records who looked at what. The queries below are for hiding a photo, which the dashboard cannot do yet, and for when the dashboard is not available.

## Find open reports

```sql
SELECT r.id, r.created_at, r.reason, r.details, r.reported_id, r.private_photo_id,
       p.id IS NOT NULL AS photo_stored, p.deleted_at AS removed_by_owner_at
FROM user_reports r
LEFT JOIN private_photos p ON p.id = r.private_photo_id
WHERE r.private_photo_id IS NOT NULL AND r.reviewed_at IS NULL AND r.is_demo = false
ORDER BY r.created_at;
```

Handle `reason = 'underage'` first. If a photo may show a person under 18, do not copy, forward or download it. Suspend the account, leave the report open so the evidence is kept, and get legal advice on the reporting duties that apply to you.

## View the reported photo

```sql
SELECT content_type, encode(data, 'base64') FROM private_photos WHERE id = '<private_photo_id>';
```

## Hide a photo that breaks the rules

This hides it from everyone, including its owner. While a report is open the bytes stay stored.

```sql
UPDATE private_photos SET deleted_at = now() WHERE id = '<private_photo_id>' AND deleted_at IS NULL;
```

To act on the account, open the report in the dashboard; suspending or banning also ends its sessions. A suspended member's private photos stop opening at once.

## Close the report

```sql
UPDATE user_reports SET reviewed_at = now() WHERE id = '<report_id>';
```

Closing the last open report allows the cleanup timer to permanently delete a hidden photo. Keep the report open for as long as the evidence is needed. A photo that was not hidden stays in the member's album.

If the member's profile row is deleted, their private photos are deleted with it, including reported ones. Suspend an account under review instead of deleting it.
