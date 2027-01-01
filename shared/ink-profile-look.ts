export const inkLookIds = ['ink', 'qivi', 'fish', 'whale', 'dragonGirl', 'dragonBoy', 'catGirl', 'catBoy'] as const
export type InkLook = typeof inkLookIds[number]

// Canonical interface names, with the original appearance names retained as
// aliases. A skin changes only the visual look, never the partner's name.
const looks = {
  ink: ['小墨 · Moki', '小墨', '墨滴', 'Moki', '小墨·Moki', '默认形象', '初始形象'],
  qivi: ['小启 · Qivi', '小启', 'Qivi', '小启·Qivi'],
  fish: ['大肥鱼·鱼酱', '鱼酱', '大肥鱼', '小鱼', '女版大肥鱼', '大肥鱼女版'],
  whale: ['大肥鱼·鱼仔', '鱼仔', '男版大肥鱼', '大肥鱼男版'],
  dragonGirl: ['防御龙·龙酱', '龙酱', '女版防御龙', '防御龙女版'],
  dragonBoy: ['防御龙·龙仔', '龙仔', '男版防御龙', '防御龙男版'],
  catGirl: ['哈吉米·米酱', '米酱', '女版哈吉米', '哈吉米女版'],
  catBoy: ['哈吉米·米仔', '米仔', '男版哈吉米', '哈吉米男版'],
} as const satisfies Record<InkLook, readonly string[]>

export const inkLookNames = (look: InkLook): readonly string[] => looks[look]
export const inkLookLabel = (look: InkLook) => looks[look][0]
export const inkLookOptions = inkLookIds.map(look =>
  inkLookLabel(look) + '（' + inkLookNames(look).slice(1).join('、') + '） ' + look).join('、')

const descriptions = {
  ink: ['墨滴精灵，尾尖泛着青光', '深蓝色墨滴，额前有金色纹饰'],
  qivi: ['它是一位穿梭于地球与星海之间的小小信使。', '深蓝斗篷、帽尖星星、金色挂坠和星光信封，无性别设定'],
  fish: ['蓝发少女，围裙上绣着小鲸鱼', '蓝色长发，白色发箍和蝴蝶结'],
  whale: ['蓝发少年，戴着鲸鱼兜帽', '蓝色短发，牛仔背带裤'],
  dragonGirl: ['白发少女，身边飘着小云朵', '白角紫瞳、龙翼、鳞尾和花结，云朵有蓝眼睛'],
  dragonBoy: ['白发少年，身边飘着小云朵', '白角紫瞳、龙翼、鳞尾和花结，云朵有蓝眼睛'],
  catGirl: ['猫耳少女，身边闪着星星', '蓝紫渐变的耳朵和猫尾，玫红与琥珀色异瞳，四芒星和伴星'],
  catBoy: ['猫耳少年，身边闪着星星', '蓝紫渐变的耳朵和猫尾，玫红与琥珀色异瞳，四芒星和伴星'],
} satisfies Record<InkLook, [string, string]>

export const inkLookDescription = (look: InkLook) => descriptions[look][0]
export const inkLookCatalog = inkLookIds.map(look =>
  [look, ...inkLookNames(look), ...descriptions[look]].join(' / ')).join('\n')
