import { MonitorSmartphone, MoonStar, SunMedium } from 'lucide-react'
import { useShellStore } from '@/store/useShellStore'
import { themeOptions } from '@/types/app'
import ChoiceMenu from '@/components/ui/ChoiceMenu'

const icons = { system: MonitorSmartphone, dark: MoonStar, light: SunMedium }
const options = themeOptions.map(option => {
  const Glyph = icons[option.value]
  return { ...option, icon: <Glyph size={16} /> }
})

export default function ThemeMenu() {
  const theme = useShellStore(state => state.theme)
  const setTheme = useShellStore(state => state.setTheme)
  const Icon = icons[theme]
  return <ChoiceMenu className="site-theme hidden md:block" label="切换主题" value={theme}
    options={options} onChange={setTheme} trigger={<Icon size={18} />} />
}
