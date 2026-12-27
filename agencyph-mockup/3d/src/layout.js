// The Ridge House: the one floor plan every module builds from. Metres, house-local = world x/z
// (house sits at the origin, pad at y = 0). North/street/arrival side is -z, city-view glass is +z,
// the pool runs along the east side (+x).
export const FOOTPRINT = { x0: -11, z0: -9, x1: 11, z1: 9 };          // 22 m x 18 m
export const FLOOR_Y = { ground: 0.15, first: 3.75, roof: 7.35 };     // finished floor level of each storey
export const CEILING_H = 3.2;                                         // clear height; slabs are 0.4 thick
export const POOL = { x0: 13, z0: -8, x1: 18, z1: 10, y: 0.1 };       // lap pool on the east terrace
export const MOTOR_COURT = { x0: -13, z0: -24, x1: 13, z1: -9 };      // paved arrival court north of the house
export const PAD_RADIUS = 30;                                         // terrain is flat inside this radius

const SQFT = 10.7639;
const r = (id, n, name, floor, x0, z0, x1, z1, faces, extra = {}) => ({
  id, n, name, floor, rect: { x0, z0, x1, z1 }, faces,
  sqm: Math.round((x1 - x0) * (z1 - z0)), sqft: Math.round((x1 - x0) * (z1 - z0) * SQFT / 10) * 10,
  photos: 3, exterior: false, ...extra,
});

// `n` is the pin number shown on that floor. `photos` = how many 3D shots / photos the room gets.
export const ROOMS = [
  // first (upper) floor
  r('primary',   1, 'Primary suite',  'first',   1, -1, 11,  9, 'City + skyline view'),
  r('bedroom2',  2, 'Bedroom two',    'first', -11,  3, -4,  9, 'City view'),
  r('study',     3, 'Study',          'first',  -4,  3,  1,  9, 'City view'),
  r('bedroom3',  4, 'Bedroom three',  'first', -11, -9, -4, -2, 'Canyon view'),
  r('spa',       5, 'Spa bath',       'first',   4, -9, 11, -1, 'Canyon + pool view'),
  // ground floor
  r('great',     1, 'Great room',     'ground', -4, -1, 11,  9, 'City + pool terrace'),
  r('kitchen',   2, 'Kitchen',        'ground', -11, 1, -4,  9, 'City view', { photos: 0 }),
  r('gallery',   3, 'Car gallery',    'ground',  3, -9, 11, -1, 'Motor court'),
  r('entrance',  4, 'Entrance',       'ground', -3, -9,  3, -1, 'Motor court', { photos: 0 }),
  // outside
  r('court',     1, 'Motor court',    'ground', -13, -24, 13, -9, 'Arrival', { photos: 0, exterior: true }),
  r('rooftop',   1, 'Rooftop terrace','roof',  -11, -9, 11,  9, 'City to canyon', { photos: 0, exterior: true }),
];
// 7 rooms x 3 shots = 21 room photos, the same count the reel's caption gives.

// Non-room interior: stair + hall. Walls go on every room edge; this is left open.
export const STAIR = { x0: -1, z0: -9, x1: 3, z1: -4 };               // first floor: inside the hall; ground: in the entrance
export const ARRIVAL_STOPS = ['court', 'gallery', 'entrance'];
export const RESIDENCE = { name: 'The Ridge House', number: '01', price: 'DEMO', beds: 5 };
export const roomById = (id) => ROOMS.find((x) => x.id === id);
