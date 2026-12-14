/** Descriptive detail only. This does not authorize spending or select an image count. */
export function hasCoverScene(text: string) {
  return /构图|竖版|竖幅|横版|排版|留白|比例|书名|标题|[23][:：][34]/u.test(text)
    && /画面|主体|主角|人物|前景|中景|背景|远景|近景|中央|中心|上方|下方|左侧|右侧/u.test(text)
    && /光影|光线|色调|配色|质感|色彩|画风|水墨|水彩|油画|插画|厚涂|写实|逆光|剪影|国风|电影感|冷光|暖光/u.test(text)
}
