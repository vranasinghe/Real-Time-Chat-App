-- Append sportswear photos to existing showcase galleries.
UPDATE profiles AS profile
SET photos = array_append(profile.photos, '/public/profiles/' || gallery.filename)
FROM (VALUES
  ('ivy', 'ivy-tennis.png'),
  ('freya', 'freya-track.png'),
  ('margot', 'margot-climbing.png'),
  ('sadie', 'sadie-volleyball.png')
) AS gallery(key, filename)
WHERE (
    (profile.id = 'seed-showcase-' || gallery.key AND profile.is_demo = false)
    OR (profile.id = 'demo-showcase-' || gallery.key AND profile.is_demo = true)
  )
  AND array_position(profile.photos, '/public/profiles/' || gallery.key || '.png') IS NOT NULL
  AND array_position(profile.photos, '/public/profiles/' || gallery.filename) IS NULL;
