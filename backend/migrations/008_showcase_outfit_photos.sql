-- Backfill the new gallery photos for showcase fixtures already in the database.
-- Keep any gallery that has changed since these fixtures were originally seeded.
UPDATE profiles AS profile
SET photos = array_append(profile.photos, '/public/profiles/' || outfit.filename)
FROM (VALUES
  ('freya', 'freya-burgundy.png'),
  ('margot', 'margot-blazer.png'),
  ('sienna', 'sienna-denim.png'),
  ('bianca', 'bianca-sage.png')
) AS outfit(key, filename)
WHERE (
    (profile.id = 'seed-showcase-' || outfit.key AND profile.is_demo = false)
    OR (profile.id = 'demo-showcase-' || outfit.key AND profile.is_demo = true)
  )
  AND profile.photos = ARRAY['/public/profiles/' || outfit.key || '.png'];
