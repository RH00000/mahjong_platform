import { FIRST_FLOWER, isFlower, tileType, type TileId } from '@mahjong/engine';

const urls = import.meta.glob<string>('./faces/*.svg', { eager: true, query: '?url', import: 'default' });

const SUITS = [['Man', 'Characters', '万'], ['Pin', 'Dots', '筒'], ['Sou', 'Bamboo', '条']] as const;
/** Engine types 27..33. */
const HONORS = [
  ['Ton', 'East', '东'], ['Nan', 'South', '南'], ['Shaa', 'West', '西'], ['Pei', 'North', '北'],
  ['Haku', 'White', '白'], ['Hatsu', 'Green', '发'], ['Chun', 'Red', '中'],
] as const;
/** Engine ids 136..143 in order: 春夏秋冬 梅兰竹菊. */
const FLOWERS = [
  ['F1-spring', 'Spring', '春'], ['F2-summer', 'Summer', '夏'], ['F3-autumn', 'Autumn', '秋'], ['F4-winter', 'Winter', '冬'],
  ['F5-plum', 'Plum', '梅'], ['F6-orchid', 'Orchid', '兰'], ['F7-bamboo', 'Bamboo flower', '竹'], ['F8-chrysanthemum', 'Chrysanthemum', '菊'],
] as const;

/** [file, English name, hanzi] for a tile id. */
const info = (id: TileId): readonly [string, string, string] => {
  if (isFlower(id)) return FLOWERS[id - FIRST_FLOWER]!;
  const t = tileType(id);
  if (t >= 27) return HONORS[t - 27]!;
  const [file, name, han] = SUITS[Math.floor(t / 9)]!;
  const n = (t % 9) + 1;
  return [`${file}${n}`, `${n} ${name}`, `${n}${han}`];
};

export const faceUrl = (id: TileId): string => urls[`./faces/${info(id)[0]}.svg`]!;
/** "5 Characters 5万", "East 东", "Plum 梅". */
export const tileName = (id: TileId): string => `${info(id)[1]} ${info(id)[2]}`;
