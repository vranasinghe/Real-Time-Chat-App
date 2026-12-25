-- Add a new photo to the original showcase galleries on existing databases.
UPDATE profiles AS profile
SET photos = array_append(profile.photos, '/public/profiles/' || gallery.new_photo)
FROM (VALUES
  ('ivy', NULL, 'ivy-boardwalk.png'),
  ('claire', NULL, 'claire-museum.png'),
  ('sadie', NULL, 'sadie-market.png'),
  ('brooke', NULL, 'brooke-station.png'),
  ('freya', 'freya-burgundy.png', 'freya-bookshop.png'),
  ('margot', 'margot-blazer.png', 'margot-hotel.png'),
  ('sienna', 'sienna-denim.png', 'sienna-diner.png'),
  ('bianca', 'bianca-sage.png', 'bianca-cinema.png')
) AS gallery(key, previous_photo, new_photo)
WHERE (
    (profile.id = 'seed-showcase-' || gallery.key AND profile.is_demo = false)
    OR (profile.id = 'demo-showcase-' || gallery.key AND profile.is_demo = true)
  )
  AND profile.photos = array_remove(ARRAY[
    '/public/profiles/' || gallery.key || '.png',
    '/public/profiles/' || gallery.previous_photo
  ], NULL);
