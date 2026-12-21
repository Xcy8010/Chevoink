import { useInfiniteQuery } from '@tanstack/react-query'
import { getPublicStyles } from '../style-learning-api'

export function usePublicStyles(novelId:string) {
  return useInfiniteQuery({
    queryKey: ['studio', novelId, 'public-styles'],
    initialPageParam: null as string | null,
    queryFn: ({pageParam}) => getPublicStyles(novelId, pageParam),
    getNextPageParam: page => page.next,
  })
}
