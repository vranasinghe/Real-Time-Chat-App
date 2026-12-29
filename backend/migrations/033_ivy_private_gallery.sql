-- Remove the formerly public photo from untouched fictional Ivy galleries.
UPDATE profiles
SET photos = array_remove(photos, '/public/profiles/ivy-beach.png')
WHERE (
  id IN ('seed-showcase-ivy', 'demo-showcase-ivy')
  OR (is_demo = true AND demo_room_id IS NOT NULL AND
      id IN ('demo-' || demo_room_id::text || '-showcase-ivy',
             'demo-' || demo_room_id::text || '-ivy'))
)
AND '/public/profiles/ivy-beach.png' = ANY(photos);
