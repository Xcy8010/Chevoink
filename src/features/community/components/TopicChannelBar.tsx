import { SlidersHorizontal } from 'lucide-react'

import ChoiceMenu from '@/components/ui/ChoiceMenu'
import { useDeviceType } from '@/hooks/useDeviceType'

export type CommunityTopic = {
  id: string
  name: string
  postCount?: number
}

type TopicChannelBarProps = {
  topics: CommunityTopic[]
  activeTopicId: string
  onChange: (topicId: string) => void
}

/** 话题频道导航（方案 8.3.1）：话题从附属属性提升为频道导航 */
export default function TopicChannelBar({
  topics,
  activeTopicId,
  onChange,
}: TopicChannelBarProps) {
  const mobile = useDeviceType() === 'mobile'
  const options = topics.map(topic => ({ value: topic.id, label: topic.id === 'all' ? '全部话题' : topic.name }))
  const current = options.find(option => option.value === activeTopicId)
  return (
    <ChoiceMenu
      className="community-topic-choice"
      label="筛选话题"
      value={activeTopicId}
      options={options}
      onChange={onChange}
      trigger={mobile ? (
        <>
          {activeTopicId !== 'all' && current && <span className="max-w-16 truncate">{current.label}</span>}
          <SlidersHorizontal size={18} aria-hidden />
        </>
      ) : undefined}
    />
  )
}
