// Both ordinary members and private demo participants use the same dating routes.
// A legacy (unscoped) demo account is never a candidate for a private room.
function sameAudience(a, b) {
  return `${a}.is_demo = ${b}.is_demo AND ${a}.demo_room_id IS NOT DISTINCT FROM ${b}.demo_room_id`;
}

function visibleTo(viewer, candidate) {
  return `EXISTS (SELECT 1 FROM profiles viewer WHERE viewer.id = ${viewer} AND ${sameAudience("viewer", candidate)})`;
}

module.exports = { sameAudience, visibleTo };
