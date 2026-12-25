-- Append beachwear photos to the existing Ivy and Freya showcase galleries.
UPDATE profiles AS profile
SET photos = array_append(profile.photos, '/public/profiles/' || gallery.filename)
FROM (VALUES
  ('ivy', 'ivy-beach.png'),
  ('freya', 'freya-cove.png')
) AS gallery(key, filename)
WHERE (
    (profile.id = 'seed-showcase-' || gallery.key AND profile.is_demo = false)
    OR (profile.id = 'demo-showcase-' || gallery.key AND profile.is_demo = true)
  )
  AND array_position(profile.photos, '/public/profiles/' || gallery.key || '.png') IS NOT NULL
  AND array_position(profile.photos, '/public/profiles/' || gallery.filename) IS NULL;
