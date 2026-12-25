-- Which persona shares a demo room with Alex. The older persona columns (demo_rooms.host_persona and
-- profiles.demo_persona) accept only 'alex' and 'elena', and widening a CHECK means dropping it, which is
-- refused on hosted databases. In those columns 'elena' therefore means "Alex's partner", named here.
ALTER TABLE demo_rooms
  ADD COLUMN partner text NOT NULL DEFAULT 'elena' CHECK (partner IN ('elena', 'ivy'));
