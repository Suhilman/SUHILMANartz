/**
 * Single source of truth for the Portfolio's text content — consumed by both
 * the on-screen React component (src/components/PortfolioDocument.js) and the
 * vector PDF generator (public/pdf/portfolio.js). Edit content here; layout
 * lives in each renderer separately since a browser and a PDF page draw very
 * differently.
 */
export default {
  name: 'Suhilman',
  role: 'Application Developer',
  roleSuffix: 'Full-Stack',
  avatarSrc: 'suhilman.jpg',
  portfolioUrl: 'https://suhilman.github.io/SUHILMANartz/',
  desc: '5+ years of building products for satellite telecom, retail POS, CRM, and internal teams. I work mostly in React, Next.js, Vue.js, and Flutter, and lately full-stack with Flutter, Frog, and PostgreSQL.',

  availableStatus: 'Available for new projects',

  highlights: [
    { n: '5+', label: 'Years Experience' },
    { n: '10+', label: 'Projects Shipped' },
    { n: '3', label: 'Industries Served' },
    { n: '24/7', label: 'Used in Production' },
  ],

  projects: [
    {
      glyph: 'MAHAPATIH', pin: 'live', pinLabel: '● Live',
      title: 'Human Affiliation, Profiling, and Target Intelligence Hub', meta: '',
      desc: 'surveillance-massal/profiling manusia untuk intelijen-militer.',
      tags: ['Next.js', 'REST', 'JWT', 'Three.Js'],
    },
    {
      glyph: 'NADIA', pin: 'live', pinLabel: '● Live',
      title: 'Network Monitoring System', meta: 'SATRIA-1 HUB · BAKTI · 2024',
      desc: 'Monitoring dashboard for the SATRIA-1 satellite HUB in Jayapura. It pulls FortiGate, Huawei core switch, and HPE ProLiant data over a JWT-secured REST API. The operations team uses it every day.',
      tags: ['Next.js', 'MUI', 'REST', 'JWT'],
    },
    {
      glyph: 'VIONA', pin: 'live', pinLabel: '● Live',
      title: 'Multi-HUB NMS Platform', meta: 'Jayapura · Manokwari · Timika',
      desc: 'Network monitoring for three BAKTI KOMINFO satellite HUBs, with a topology map, alert routing, and one device-status view for all regions.',
      tags: ['Next.js', 'Google Maps', 'AWS'],
    },
    {
      glyph: 'LOOKUP IP', pin: 'internal', pinLabel: 'Internal',
      title: 'Internal Tools · LNM Module', meta: 'BIS DATA · 2024',
      desc: 'Internal NOC tool. I built the Landscape Monitoring System module, maintained the AWS infrastructure, and fixed bugs in VionaApp.',
      tags: ['React', 'Node.js', 'AWS', 'Maps API'],
    },
    {
      glyph: 'ARTZ HR', pin: 'internal', pinLabel: 'Internal',
      title: 'Full-Stack HR Platform', meta: 'BIS DATA · 2024',
      desc: 'Full-stack HR platform: attendance, payroll, leave, role-based access, and audit logs. Built mobile-first for employees in the field.',
      tags: ['Flutter', 'Frog', 'Dart', 'PostgreSQL'],
    },
    {
      glyph: 'BDI Chat', pin: 'internal', pinLabel: 'Internal',
      title: 'Real-Time Messaging + AI', meta: 'BIS DATA · 2024',
      desc: 'Team chat with a built-in AI assistant, running over WebSocket with PostgreSQL full-text search, push notifications, and an offline cache.',
      tags: ['Flutter', 'Frog', 'WebSocket', 'PostgreSQL'],
    },
    {
      glyph: 'ELARA', pin: 'internal', pinLabel: 'Internal',
      title: 'Enterprise AI Chat Assistant', meta: 'BIS DATA · 2025',
      desc: 'Enterprise Logic, Analytics & Responsiveness Assistant. A chat assistant for drafting, planning, and Q&A over text, documents, sheets, and slides.',
      tags: ['Next.js', 'AI Chat', 'Markdown'],
    },
    {
      glyph: 'Benggala', pin: 'live', pinLabel: '● Live',
      title: 'Procurement Monitoring · LKPP', meta: 'BIS DATA · 2026',
      desc: 'Real-time dashboard for Indonesia’s national procurement agency. It tracks tender methods, budget allocation, and the top government work units nationwide.',
      tags: ['Next.js', 'Dashboard', 'REST'],
    },
    {
      glyph: 'BeetPOS', pin: 'shipped', pinLabel: 'Shipped',
      title: 'POS & Clinic Back-Office', meta: 'Life Tech · 2021–2023',
      desc: 'UI/UX and back-office for a multi-tenant POS used by shops and clinics, with Tokopedia and Shopee sync and QRIS payments.',
      tags: ['React', 'Vue.js', 'Vuetify', 'Figma'],
    },
    {
      glyph: 'CRM MRT', pin: 'shipped', pinLabel: 'Shipped',
      title: 'Customer Relationship Mgmt', meta: 'Life Tech · 2021–2023',
      desc: 'A CRM I designed and built from scratch, with payment integration, role-based dashboards, and a customer activity timeline.',
      tags: ['Vue.js', 'Vuetify', 'REST API'],
    },
    {
      glyph: 'BeetClinic', pin: 'shipped', pinLabel: 'Shipped',
      title: 'Clinic POS Variant', meta: 'Life Tech · 2021–2023',
      desc: 'The clinic version of BeetPOS, with appointments, billing, and QRIS payments. I co-designed the UI/UX and built the front end.',
      tags: ['Vue.js', 'Vuetify', 'Figma'],
    },
    {
      glyph: 'Cave POS', pin: 'shipped', pinLabel: 'Shipped',
      title: 'Cashier + Real-Time Chat', meta: 'Cave Laundry · 2020–2021',
      desc: 'Cashier app for a laundry chain, with real-time WebSocket chat between the counter and operations.',
      tags: ['Laravel', 'MySQL', 'jQuery'],
    },
  ],

  // One quiet line under the Featured Work grid: more shipped work exists beyond these cards.
  moreProjects: 'Plus 10+ more projects not listed here.',

  techStack: [
    'React', 'Next.js', 'Vue.js', 'Flutter', 'Dart', 'Frog', 'JavaScript', 'TypeScript',
    'Python', 'Rust', 'Node.js', 'Express', 'Laravel', 'PHP', 'Swift',
    'PostgreSQL', 'MySQL', 'MongoDB', 'Docker', 'MUI', 'Tailwind', 'Vuetify', 'Figma',
    'REST API', 'WebSocket', 'JWT', 'Cloudflare', 'AWS', 'GitHub',
  ],

  contactSub: 'Open to freelance work, product roles, and collaborations.',
  contact: [
    { label: 'Email', value: 'Suhilman.sch@gmail.com' },
    { label: 'Phone', value: '+62 851-7233-5192' },
    { label: 'LinkedIn', value: 'linkedin.com/in/suhilman' },
    { label: 'GitHub', value: 'github.com/Suhilman' },
    { label: 'Location', value: 'Ciawi, Bogor 16720, Indonesia' },
  ],
};
