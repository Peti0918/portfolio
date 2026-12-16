// Az oldal közös adatai: ha itt átírod, mindenhol megváltozik.
const NAME = 'Horváth Péter';

export const SITE = {
  name: NAME,
  title: `${NAME} – portfólió`,
  description: 'Mérnökinformatikus hallgató, gyakornoki helyet keresek full-stack / szoftverfejlesztő területen.',
  lang: 'hu',
};

export const LINKS = {
  github: 'https://github.com/peti0918',
  // Üres szöveg = a LinkedIn link nem jelenik meg.
  linkedin: 'https://www.linkedin.com/in/p%C3%A9ter-horv%C3%A1th-47035b445/',
  email: 'mailto:horv.peti14@gmail.com',
};

// A játék (Falling to Hell) külön alkalmazás a saját aldomainjén, saját repóval
export const GAME = {
  url: 'https://jatek.horvathpeter.dev',
  leaderboard: 'https://jatek.horvathpeter.dev/ranglista',
  github: 'https://github.com/Peti0918/falling-to-hell',
};

// Az önéletrajz (public/ mappa). A régi /cv.pdf cím a public/_redirects-ben ide irányít át.
export const CV = '/Horvath_Peter_HU_CV.pdf';

// A könyv adatai
export const BOOK = {
  title: 'Necromancer',
  // TODO: írd át a könyv rövid leírására (pl. a Royal Road-os ismertetőre)
  description: 'Egy fejezetenként megjelenő fantasy történet. A story angol nyelvű dark fantasy OP főszereplővel',
  lang: 'en',
  royalroad: 'https://www.royalroad.com/fiction/204544/necromancer',
};

// A fejléc menüpontjai
export const NAV = [
  { href: '/projektek', label: 'Projektek' },
  { href: '/konyv', label: 'Könyv' },
  { href: 'https://jatek.horvathpeter.dev', label: 'Játék' },
  { href: '/rolam', label: 'Rólam' },
];
