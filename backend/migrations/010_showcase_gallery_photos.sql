-- Extend the six original women's showcase galleries on existing databases.
UPDATE profiles AS profile
SET photos = array_append(profile.photos, '/public/profiles/' || gallery.filename)
FROM (VALUES
  ('maya', 'maya-terrace.png'),
  ('isla', 'isla-tram.png'),
  ('amara', 'amara-ceramics.png'),
  ('hana', 'hana-concert.png'),
  ('sofia', 'sofia-studio.png'),
  ('naomi', 'naomi-rehearsal.png')
) AS gallery(key, filename)
WHERE (
    (profile.id = 'seed-showcase-' || gallery.key AND profile.is_demo = false)
    OR (profile.id = 'demo-showcase-' || gallery.key AND profile.is_demo = true)
  )
  AND array_position(profile.photos, '/public/profiles/' || gallery.key || '.png') IS NOT NULL
  AND array_position(profile.photos, '/public/profiles/' || gallery.filename) IS NULL;
