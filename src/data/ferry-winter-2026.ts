const travelmar = 'https://www.travelmar.it/en/timetable'
const grassi = 'https://www.grassiboatpositano.com/en/ferry-tickets'
const nlg = 'https://www.nlg.it/en/routes/'
const alicost = 'https://www.alicost.it/'

interface Schedule {
  title: string
  headers: string[]
  rows: string[][]
}

interface Operator {
  id: string
  name: string
  summary: string
  sources: [string, string][]
  tables: Schedule[]
}

function coastalDepartures(port: string, rows: string[][]): Schedule {
  return { title: 'From ' + port, headers: ['Destination', 'Departures', 'Journey time', 'Fare'], rows }
}

const bothWays = ['Route', 'Outbound', 'Return']

export const operators: Operator[] = [
  {
    id: 'travelmar',
    name: 'Travelmar',
    summary: 'In Salerno, use Piazza della Concordia near the station. Starred sailings call at both Cetara and Maiori. Times and adult one-way fares are from the operator’s current timetable.',
    sources: [['Current timetable', travelmar]],
    tables: [
      coastalDepartures('Salerno · Piazza della Concordia', [
        ['Amalfi', '09:00*, 09:40*, 11:10, 14:10', '35 min · 60 min*', '12.00'],
        ['Positano', '09:40*, 11:10, 14:10', '70 min · 80 min*', '17.00'],
        ['Cetara', '09:00, 09:40', '10 min', '7.50'],
        ['Maiori', '09:00, 09:40', '30 min', '10.00'],
      ]),
      coastalDepartures('Amalfi', [
        ['Salerno · Concordia', '10:35, 13:00*, 14:15*, 16:30*', '35 min · 60 min*', '12.00'],
        ['Positano', '10:40, 12:00, 15:00', '25 min', '10.00'],
        ['Maiori', '13:00, 14:15, 16:30', '15 min', '5.00'],
        ['Cetara', '13:00, 14:15, 16:30', '40 min', '9.00'],
      ]),
      coastalDepartures('Positano', [
        ['Salerno · Concordia', '12:10*, 13:30*, 15:30*', '80 min*', '17.00'],
        ['Amalfi', '12:10, 13:30, 15:30', '25 min', '10.00'],
        ['Maiori', '12:10, 13:30, 15:30', '45 min', '15.00'],
        ['Cetara', '12:10, 13:30, 15:30', '70 min', '17.00'],
      ]),
      coastalDepartures('Maiori', [
        ['Salerno · Concordia', '13:20, 14:30, 16:45', '30 min', '10.00'],
        ['Amalfi', '09:35, 10:20', '15 min', '5.00'],
        ['Positano', '10:20', '45 min', '15.00'],
        ['Cetara', '13:20, 14:30, 16:45', '20 min', '8.00'],
      ]),
      coastalDepartures('Cetara', [
        ['Salerno · Concordia', '13:40, 14:45, 17:00', '10 min', '7.50'],
        ['Amalfi', '09:15, 10:00', '40 min', '9.00'],
        ['Positano', '10:00', '70 min', '17.00'],
        ['Maiori', '09:15, 10:00', '20 min', '8.00'],
      ]),
    ],
  },
  {
    id: 'grassi-junior-ferries',
    name: 'Grassi Junior Ferries',
    summary: 'The winter timetable runs through 14 March 2027. Coastal crossings run on Fridays and Sundays. Boats to Capri run on Thursdays and Saturdays. In Salerno, board at Masuccio pier, Piazza della Concordia. Where the posters differ, the Salerno and Positano rows follow the poster for that port. Confirm the Maiori to Cetara return directly with Grassi Junior.',
    sources: [['Official winter posters', grassi]],
    tables: [
      {
        title: 'Friday & Sunday',
        headers: bothWays,
        rows: [
          ['Salerno → Positano', '09:50, 14:35, 18:25', '08:40, 12:50, 16:45'],
          ['Salerno → Amalfi', '09:50, 14:35', '13:15, 17:25'],
          ['Salerno → Maiori', '09:50', '13:50'],
          ['Salerno → Cetara', '09:50', '14:15'],
          ['Positano → Amalfi', '08:40, 12:50, 16:45', '11:00, 15:10, 17:25'],
          ['Positano → Maiori', '08:40, 12:50', '10:35, 13:50'],
          ['Positano → Cetara', '08:40, 12:50', '10:15, 14:15'],
          ['Amalfi → Cetara', '09:10, 13:15', '10:15, 14:15'],
          ['Amalfi → Maiori', '13:15', '10:35, 13:50'],
          ['Amalfi → Minori', '13:15', 'No return listed'],
          ['Cetara → Maiori', '10:15', 'Confirm with Grassi Junior'],
        ],
      },
      {
        title: 'Thursday & Saturday',
        headers: bothWays,
        rows: [
          ['Salerno → Capri', '10:58', '18:20'],
          ['Positano → Capri', '10:00, 14:35', '13:10, 18:20'],
          ['Salerno → Positano', '20:25', '10:00, 19:05'],
          ['Positano → Amalfi', '19:05', '19:30'],
          ['Capri → Amalfi', '18:20', 'No return listed'],
        ],
      },
    ],
  },
  {
    id: 'positano-jet',
    name: 'Positano Jet',
    summary: 'Positano Jet has no regular winter timetable. Its booking calendar lists sailings between Amalfi, Positano and Capri on Saturday 12 December, with a morning boat from Salerno Manfredi. For any other day, check your exact date with the operator.',
    sources: [['Check a sailing date', 'https://booking.positanojet.it/?lang=en']],
    tables: [
      {
        title: 'Saturday 12 December',
        headers: bothWays,
        rows: [
          ['Amalfi → Positano', '09:45, 13:20, 16:25', '12:20, 15:55'],
          ['Amalfi → Capri', '09:45, 13:20, 16:25', '11:15, 15:10'],
          ['Positano → Capri', '10:20, 14:00, 17:00', '11:15, 15:10'],
          ['Salerno Manfredi → Amalfi', '08:55', 'No return confirmed'],
          ['Salerno Manfredi → Positano', '08:55', 'No return confirmed'],
          ['Salerno Manfredi → Capri', '08:55', 'No return confirmed'],
        ],
      },
    ],
  },
  {
    id: 'nlg',
    name: 'NLG',
    summary: 'Weekend sailings connect Naples Beverello, Amalfi and Positano through 31 March 2027. The Sorrento crossings below run on Sundays.',
    sources: [
      ['Naples–Amalfi', nlg + 'line-napoli-beverello-amalfi/'],
      ['Naples–Positano', nlg + 'napolibeverello-positano/'],
      ['Positano–Amalfi', nlg + 'positano-amalfi-m-n-picasso/'],
      ['Sorrento–Amalfi', nlg + 'sorrento-amalfi-m-n-picasso/'],
      ['Sorrento–Positano', nlg + 'positano-sorrento-m-n-picasso/'],
    ],
    tables: [
      {
        title: 'Saturday',
        headers: bothWays,
        rows: [
          ['Naples Beverello → Amalfi', '09:15', '17:00'],
          ['Naples Beverello → Positano', '09:15', '16:35'],
          ['Amalfi → Positano', '10:30', '16:24'],
        ],
      },
      {
        title: 'Sunday',
        headers: bothWays,
        rows: [
          ['Naples Beverello → Amalfi', '10:00', '15:45'],
          ['Naples Beverello → Positano', '10:00', '16:24'],
          ['Amalfi → Positano', '15:45', 'No return listed'],
          ['Sorrento → Amalfi', '11:00', '15:45'],
          ['Sorrento → Positano', '11:00', '16:24'],
        ],
      },
    ],
  },
  {
    id: 'alicost',
    name: 'Alicost',
    summary: 'Alicost has published these sailings through 31 December 2026 and has not yet announced January. Friday boats use Masuccio pier in Salerno. On the other six days the morning boat leaves from Molo Manfredi.',
    sources: [
      ['Capri timetable', alicost + 'aliscafi-per-capri/?year=2026'],
      ['Positano timetable', alicost + 'traghetti-veloci-per-positano/?year=2026'],
    ],
    tables: [
      {
        title: 'Every day except Friday',
        headers: bothWays,
        rows: [
          ['Salerno Manfredi → Capri', '08:40', '16:25'],
          ['Amalfi → Capri', '09:35', '16:25'],
          ['Positano → Capri', '10:05', '16:25'],
          ['Salerno Manfredi → Positano', '08:40', '17:28'],
          ['Minori → Positano', '09:05', '17:28'],
          ['Amalfi → Positano', '09:35', '17:28'],
        ],
      },
      {
        title: 'Friday',
        headers: bothWays,
        rows: [
          ['Salerno Masuccio → Positano', '08:00', '16:35'],
          ['Cetara → Positano', '08:20', 'No return to Cetara'],
          ['Maiori → Positano', '08:55', '16:35'],
          ['Amalfi → Positano', '09:10', '16:35'],
          ['Positano → Capri', '09:30', '15:45'],
        ],
      },
      {
        title: 'Additional Wednesday sailings',
        headers: ['From', 'To', 'Departures'],
        rows: [
          ['Capri · Principale', 'Positano', '14:05'],
          ['Positano', 'Salerno Masuccio', '14:50'],
        ],
      },
    ],
  },
]

export type OperatorStatus = 'daily' | 'limited' | 'dated' | 'paused'

export interface OperatorCard {
  image: string
  imageAlt: string
  imagePosition?: string
  status: OperatorStatus
  statusLabel: string
  /** What the timetable on this page covers, shown on the card. */
  validLabel: string
  /** Last day (Europe/Rome) the published sailings cover. After it the card is marked as ended. */
  validUntil?: string
  serves: string[]
  /** Monday to Sunday. Empty string = no sailings that day. */
  week: string[]
  weekNote: string
  /** Seasonal routes that are not sailing now. */
  paused: { route: string; back: string }[]
}

const everyDay = (label: string) => Array.from({ length: 7 }, () => label)

export const operatorCards: Record<string, OperatorCard> = {
  travelmar: {
    image: 'travelmar',
    imageAlt: 'Paper-cut illustration of a Travelmar ferry moored below Atrani',
    status: 'daily',
    statusLabel: 'Sailing daily',
    validLabel: 'December timetable',
    serves: ['Salerno', 'Cetara', 'Maiori', 'Amalfi', 'Positano'],
    week: everyDay('Coast'),
    weekNote: 'Every day, Salerno to Positano',
    paused: [{ route: 'Minori, Vietri sul Mare, Salerno Molo Manfredi', back: 'April 2027' }],
  },
  'grassi-junior-ferries': {
    image: 'grassi-junior',
    imageAlt: 'Paper-cut illustration of a ferry below a town on the Amalfi Coast',
    status: 'limited',
    statusLabel: '4 days a week',
    validLabel: 'Winter timetable to 14 March 2027',
    validUntil: '2027-03-14',
    serves: ['Salerno', 'Cetara', 'Maiori', 'Minori', 'Amalfi', 'Positano', 'Capri'],
    week: ['', '', '', 'Capri', 'Coast', 'Capri', 'Coast'],
    weekNote: 'Thu & Sat to Capri · Fri & Sun along the coast',
    paused: [{ route: 'Summer timetable', back: '15 March 2027' }],
  },
  'positano-jet': {
    image: 'positano-jet',
    imageAlt: 'Paper-cut illustration of a small ferry off Positano',
    status: 'dated',
    statusLabel: 'Selected dates only',
    validLabel: 'Confirmed for Saturday 12 December',
    validUntil: '2026-12-12',
    serves: ['Salerno Manfredi', 'Amalfi', 'Positano', 'Capri'],
    week: ['', '', '', '', '', '12 Dec', ''],
    weekNote: 'Saturday 12 December only',
    paused: [{ route: 'Regular timetable (ended 31 October)', back: 'no dates yet' }],
  },
  nlg: {
    image: 'nlg',
    imageAlt: 'Paper-cut illustration of a ferry entering a harbour',
    status: 'limited',
    statusLabel: 'Weekends only',
    validLabel: 'Weekend sailings to 31 March 2027',
    validUntil: '2027-03-31',
    serves: ['Naples Beverello', 'Sorrento', 'Amalfi', 'Positano'],
    week: ['', '', '', '', '', 'Naples', 'Naples · Sorrento'],
    weekNote: 'Sat & Sun from Naples · Sun from Sorrento',
    paused: [
      { route: 'Daily Sorrento boats, Capri from Amalfi and Positano', back: '1 April 2027' },
      { route: 'Salerno Manfredi and Castellammare to Amalfi', back: 'no dates yet' },
    ],
  },
  alicost: {
    image: 'alicost',
    imageAlt: 'Paper-cut illustration of an Alicost ferry at sea',
    status: 'daily',
    statusLabel: 'Sailing daily',
    validLabel: 'Published to 31 December 2026',
    validUntil: '2026-12-31',
    serves: ['Salerno', 'Cetara', 'Maiori', 'Minori', 'Amalfi', 'Positano', 'Capri'],
    week: ['Capri', 'Capri', 'Capri', 'Capri', 'Positano', 'Capri', 'Capri'],
    weekNote: 'Capri and Positano daily · Friday boats run a separate Positano route',
    paused: [
      { route: 'Ischia and Procida', back: '2 April 2027' },
      { route: 'Sorrento', back: 'no dates yet' },
      { route: 'January sailings', back: 'not announced' },
    ],
  },
}
