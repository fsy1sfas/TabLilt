import type { IconName } from './dom.ts';

export const examples: Array<{ heading: string; icon: IconName; lines: string[] }> = [
  {
    heading: '打开与搜索',
    icon: 'Search',
    lines: [
      '去 B 站搜星空摄影，然后打开第二个',
      '读出前三个搜索结果',
      '在京东搜降噪耳机',
      '用必应搜索周末去哪玩',
      '打开 GitHub',
    ],
  },
  {
    heading: '书签与历史',
    icon: 'Bookmark',
    lines: ['打开我收藏的剪辑教程', '找一下昨天看过的显卡评测', '第二个', '收藏这个网页'],
  },
  {
    heading: '网页操作',
    icon: 'MousePointerClick',
    lines: ['显示编号', '点五号', '往下翻两屏', '找到退款规则', '输入一段春天的故事'],
  },
  {
    heading: '播放控制',
    icon: 'Video',
    lines: ['快进三十秒', '跳到两分十五秒', '调成一点五倍速', '声音小一点', '暂停视频'],
  },
  {
    heading: '阅读与讨论',
    icon: 'BookOpen',
    lines: [
      '读一下选中的文字',
      '帮我总结这篇文章',
      '看一下这个界面哪里不合理',
      '记住这页',
      '和刚才的网页对比一下',
    ],
  },
  {
    heading: '标签页管理',
    icon: 'PanelsTopLeft',
    lines: [
      '打开第三个标签页',
      '找到正在发声的标签页',
      '按网站整理标签页',
      '关闭重复标签页',
      '恢复刚才关闭的标签页',
    ],
  },
  {
    heading: '临时记录',
    icon: 'NotebookPen',
    lines: ['把选中的文字存到笔记', '把上条回复加入摘记', '打开我的摘记', '忘记对比页'],
  },
  {
    heading: '通话控制',
    icon: 'AudioLines',
    lines: ['等一下', '撤销上一步', '查看用量', '暂停通话', '结束通话'],
  },
];
