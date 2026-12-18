/**
 * Single source of truth for the CV's text content — consumed by both the
 * on-screen React component (src/components/CvDocument.js) and the vector
 * PDF generator (public/pdf/cv.js). Edit content here; layout/styling lives
 * in each renderer separately since a browser and a PDF page draw very
 * differently.
 */
export default {
  name: 'Suhilman',
  role: 'Application Developer',
  status: 'Open to new roles',
  avatarSrc: 'suhilman.jpg',
  portfolioUrl: 'https://suhilman.github.io/SUHILMANartz/',

  contact: [
    { label: 'Phone', value: '+62 851-7233-5192' },
    { label: 'Email', value: 'Suhilman.sch@gmail.com' },
    { label: 'Location', value: 'Ciawi, Bogor 16720, Indonesia' },
    { label: 'Portfolio', value: 'suhilman.github.io/SUHILMANartz' },
    { label: 'LinkedIn', value: 'linkedin.com/in/suhilman' },
    { label: 'GitHub', value: 'github.com/Suhilman' },
  ],

  professionalSkills: [
    { name: 'React / Next.js / Vue.js' },
    { name: 'Dart / Flutter / Frog' },
    { name: 'PostgreSQL / MySQL / MongoDB' },
    { name: 'UI/UX Design (Figma)' },
    { name: 'Laravel / Node.js / PHP' },
    { name: 'Python / Rust' },
    { name: 'Swift / React Native' },
  ],

  softSkills: [
    { name: 'Communication' },
    { name: 'System Analysis' },
    { name: 'Problem Solving' },
    { name: 'Algorithm & Logic' },
  ],

  languages: [
    { name: 'Indonesian', level: 'Native' },
    { name: 'English', level: 'Professional' },
  ],

  profile: [
    { text: 'Application developer with ', strong: false },
    { text: '5+ years', strong: true },
    { text: ' of building products for satellite telecom, retail POS, CRM, and internal teams. I work mostly in ', strong: false },
    { text: 'React, Next.js, Vue.js, and Flutter', strong: true },
    { text: ', and lately full-stack with Flutter, Frog, and PostgreSQL. I led the UI/UX of the network monitoring dashboard that the ', strong: false },
    { text: 'BAKTI KOMINFO', strong: true },
    { text: ' team uses every day to run the SATRIA-1 satellite HUB.', strong: false },
  ],

  jobs: [
    {
      company: 'PT. BIS DATA INDONESIA',
      period: '08/2023 — Present',
      role: 'Supervisor Front-End',
      location: 'Jakarta, Indonesia',
      bullets: [
        [{ text: 'MAHAPATIH Human Affiliation, Profiling, and Target Intelligence Hub.', strong: true }, { text: ' surveillance-massal/profiling manusia untuk kepentingan intelijen-militer', strong: false }],
        [{ text: 'NADIA · NMS for the SATRIA-1 Satellite HUB (BAKTI KOMINFO, Jayapura):', strong: true }, { text: ' led the UI/UX and built the web and mobile monitoring apps in Next.js and MUI, merging FortiGate, Huawei core switch, and HPE ProLiant data into one dashboard for the HUB operators.', strong: false }],
        [{ text: 'VIONA · Multi-HUB NMS (Jayapura, Manokwari, Timika):', strong: true }, { text: ' extended monitoring from 1 to 3 satellite HUBs in Next.js and MUI, with a topology map and alert routing that show every region’s device status in one view.', strong: false }],
        [{ text: 'LOOKUP MY IP:', strong: true }, { text: ' built a NOC tool in React and Node.js that tracks device IPs, geolocation, and network data; ran its AWS infrastructure and reported to BAKTI KOMINFO weekly.', strong: false }],
        [{ text: 'ARTZ HR:', strong: true }, { text: ' built a full-stack HR platform in Flutter, Dart Frog, and PostgreSQL: 4 modules (attendance, payroll, leave, directory), role-based access, and audit logs on mobile and web.', strong: false }],
        [{ text: 'BDI Chat:', strong: true }, { text: ' built real-time team chat in Flutter and Dart Frog over WebSocket, with channels, DMs, file sharing, PostgreSQL full-text search, and offline reading.', strong: false }],
        [{ text: 'ELARA · Enterprise Logic, Analytics & Responsiveness Assistant:', strong: true }, { text: ' built an AI chat assistant in Next.js that helps users draft, plan, and get answers from text, documents, sheets, and slides.', strong: false }],
        [{ text: 'Benggala · Monitoring Pengadaan, LKPP:', strong: true }, { text: ' built a real-time Next.js dashboard for Indonesia’s national procurement agency that tracks tender methods, budget allocation, and top government work units nationwide.', strong: false }],
      ],
      tech: 'JavaScript · Next.js · MUI · Dart · Flutter · Frog · PostgreSQL · WebSocket · JWT · Cloudflare · AWS · GitHub · Figma · Google Maps API',
    },
    {
      company: 'PT. Life Tech Tanpa Batas',
      period: '08/2021 — 08/2023',
      role: 'Front End Developer',
      location: 'Bandung, Indonesia',
      bullets: [
        [{ text: 'BeetPOS & BeetClinic:', strong: true }, { text: ' designed the UI/UX in Figma and built the back-offices in React and Vue.js; integrated Tokopedia, Shopee, and QRIS so merchants handle 2 marketplaces and QR payments from one system.', strong: false }],
        [{ text: 'CRM MRT:', strong: true }, { text: ' designed and built a CRM in Vue.js and Vuetify with payment integration, role-based dashboards, and a customer activity timeline, giving staff one place to follow each customer.', strong: false }],
        [{ text: 'Reviewed code, fixed payment-method bugs, and ran staging and production releases together with the product and back-end teams.', strong: false }],
      ],
      tech: 'React.js · Vue.js · Vuetify · REST API · Figma · Photoshop · GitHub',
    },
    {
      company: 'Cave Laundry',
      period: '12/2020 — 03/2021',
      role: 'Full Stack Developer',
      location: 'Bogor, Indonesia',
      bullets: [
        [{ text: 'Built a cashier app in Laravel, MySQL, and jQuery with real-time WebSocket chat that keeps the counter and the operations team in sync.', strong: false }],
        [{ text: 'Deployed to staging and production, then improved the app from store operators’ feedback.', strong: false }],
      ],
      tech: 'Bootstrap · Laravel · MySQL · jQuery',
    },
  ],

  education: [
    { school: 'Pakuan University', major: 'Computer Science', year: '2017 — 2024' },
    { school: 'SMK Wikrama Bogor', major: 'Software Engineering', year: '2014 — 2017' },
    { school: 'SMP Negeri 2 Megamendung', major: 'Junior High School', year: '2011 — 2014' },
    { school: 'SD Negeri Ciawi 03', major: 'Elementary School', year: '2006 — 2011' },
  ],

  techStack: [
    'React', 'Next.js', 'Vue.js', 'Flutter', 'Dart', 'Frog', 'JavaScript', 'TypeScript',
    'Python', 'Rust', 'Node.js', 'Laravel', 'PHP', 'Swift', 'PostgreSQL', 'MySQL', 'MongoDB', 'Docker',
    'MUI', 'Tailwind', 'Vuetify', 'Figma', 'REST API', 'WebSocket', 'JWT', 'Cloudflare',
    'AWS', 'GitHub',
  ],
};
