-- Repair only untouched fictional showcase galleries on existing installations.
UPDATE profiles AS profile
SET photos = ARRAY['/public/profiles/' || gallery.first_photo, '/public/profiles/' || gallery.second_photo]
FROM (VALUES
  ('anika', 'anika.webp', 'anika-lifestyle.webp'),
  ('diya', 'diya.webp', 'diya-lifestyle.webp'),
  ('nisha', 'nisha.webp', 'nisha-lifestyle.webp'),
  ('meera', 'meera.webp', 'meera-lifestyle.webp'),
  ('kavya', 'kavya.webp', 'kavya-lifestyle.webp'),
  ('zara', 'zara.webp', 'zara-lifestyle.webp'),
  ('aisha', 'aisha.webp', 'aisha-lifestyle.webp'),
  ('nadia', 'nadia.webp', 'nadia-lifestyle.webp'),
  ('priya', 'priya.webp', 'priya-lifestyle.webp'),
  ('yuna', 'yuna.webp', 'yuna-lifestyle.webp'),
  ('elise', 'elise.webp', 'elise-lifestyle.webp'),
  ('ethan', 'ethan.webp', 'ethan-lifestyle.webp'),
  ('noah', 'noah.webp', 'noah-lifestyle.webp'),
  ('arjun', 'arjun.webp', 'arjun-lifestyle.webp'),
  ('theo', 'theo.webp', 'theo-lifestyle.webp'),
  ('kenji', 'kenji.webp', 'kenji-lifestyle.webp'),
  ('daniel', 'daniel.webp', 'daniel-lifestyle.webp'),
  ('amir', 'amir.webp', 'amir-lifestyle.webp'),
  ('adrian', 'adrian.png', 'adrian-lifestyle.webp'),
  ('julian', 'julian.png', 'julian-lifestyle.webp'),
  ('kai', 'kai.png', 'kai-lifestyle.webp'),
  ('owen', 'owen.png', 'owen-lifestyle.webp')
) AS gallery(key, first_photo, second_photo)
WHERE (
  (profile.id = 'seed-showcase-' || gallery.key AND profile.is_demo = false)
  OR (profile.id = 'demo-showcase-' || gallery.key AND profile.is_demo = true)
  OR (profile.is_demo = true AND profile.demo_room_id IS NOT NULL
      AND profile.id = 'demo-' || profile.demo_room_id::text || '-showcase-' || gallery.key)
)
AND profile.photos = ARRAY['/public/profiles/' || gallery.key || '.png'];
