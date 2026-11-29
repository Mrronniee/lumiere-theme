/**
 * LUMIERE — Theme Shopify Mode
 * Wishlist, Quick View, Markets, panier AJAX, recherche predictive
 */

(function () {
  'use strict';

  /**
   * Donnees du theme : un bloc <script type="application/json" id="ThemeData">
   * rendu par layout/theme.liquid, lu ici par JSON.parse. Aucune valeur Liquid
   * n'est posee dans un script executable (bloc JSON inerte). Les routes et la
   * devise restent exposees sur window pour les applications qui les lisent.
   */
  const themeData = (() => {
    const el = document.getElementById('ThemeData');
    if (!el) return {};
    try {
      return JSON.parse(el.textContent) || {};
    } catch (err) {
      return {};
    }
  })();
  const strings = themeData.strings || {};
  // Marge entre un element focalise et un bandeau fixe (WCAG 2.4.11) : voir
  // Markets.reserverPlace et Markets.gardeFocus.
  const MARGE_FOCUS_PX = 8;
  const routes = themeData.routes || {};
  window.Shopify = window.Shopify || {};
  if (!window.Shopify.currency && themeData.currency) {
    window.Shopify.currency = { active: themeData.currency, rate: '1.0' };
  }
  if (!window.routes) window.routes = routes;

  // ============================================
  // UTILITAIRES
  // ============================================
  const utils = {
    /**
     * Fait avancer un champ de quantite d'un pas (delta = -1, 0 ou 1) en
     * respectant les regles de quantite de la variante : min, step (vente par
     * lot) et max portes par le champ. delta 0 ramene la valeur sur la grille.
     *
     * @param {HTMLInputElement} input - Le champ de quantite.
     * @param {number} delta - Nombre de pas.
     */
    stepQuantity(input, delta) {
      const min = Number(input.min) || 1;
      const step = Number(input.step) || 1;
      const max = input.max ? Number(input.max) : Infinity;
      let value = parseInt(input.value, 10);
      if (Number.isNaN(value)) value = min;
      value += delta * step;
      value = min + Math.round((value - min) / step) * step;
      input.value = String(Math.min(Math.max(value, min), max));
    },

    debounce(fn, wait) {
      let timeout;
      return function (...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => fn.apply(this, args), wait);
      };
    },

    /**
     * La forme de pluriel de la langue de la page pour n (« one », « other », et
     * ce que la langue demande de plus).
     *
     * Le choix vient d'Intl.PluralRules et de rien d'autre. Une regle ecrite a
     * la main se trompe des qu'on change de langue, et la 1.7.3 en gardait une
     * en repli — « n === 1 ? one : other » — qui donnait « 0 articles » la ou le
     * francais veut « 0 article » (le francais met 0 au singulier, l'anglais au
     * pluriel). Quand l'API manque (navigateur d'avant 2018) on rend « other »,
     * la seule forme que toutes les langues possedent : c'est un defaut, pas une
     * regle de pluriel.
     *
     * @param {number} n - Le compte.
     * @returns {string} Le nom de la forme.
     */
    pluralForm(n) {
      if (typeof Intl !== 'undefined' && Intl.PluralRules) {
        try {
          return new Intl.PluralRules(document.documentElement.lang || 'en').select(n);
        } catch (err) {
          // Langue non reconnue : on rend « other » ci-dessous.
        }
      }
      return 'other';
    },

    /**
     * Rend un texte pluralise a partir des deux formes portees par l'element en
     * data-template-one et data-template-other, « [count] » remplace par n.
     *
     * Pourquoi : une cle de locale pluralisee (.one / .other) appelee en Liquid
     * avec une CHAINE au lieu d'un nombre fige la forme singulier — Shopify ne
     * peut pas choisir. Mesure 1.7.2 : « 2 article » en FR et « 2 item » en EN
     * des 2 favoris (sections/wishlist.liquid). Les deux formes partent donc du
     * Liquid et c'est ici qu'on tranche.
     *
     * @param {HTMLElement} el - Element portant les deux formes en data-*.
     * @param {number} n - Le compte.
     * @returns {string} Le texte pluralise, ou '' si aucune forme n'est fournie.
     */
    pluralTemplate(el, n) {
      const forme = this.pluralForm(n);
      const cle = `template${forme.charAt(0).toUpperCase()}${forme.slice(1)}`;
      const tpl = el.dataset[cle] || el.dataset.templateOther || el.dataset.template || '';
      return tpl.replace('[count]', n);
    },

    /**
     * Meme choix de forme, mais sur des formes passees en objet plutot que
     * portees par un element : les textes du bloc ThemeData, qui ne vivent
     * sur aucune balise (partage de la liste d'envies, layout/theme.liquid).
     *
     * @param {Object<string, string>|string} formes - Les formes de la cle, par
     *   nom ; une chaine simple est rendue telle quelle (cle non pluralisee).
     * @param {number} n - Le compte.
     * @returns {string} Le texte pluralise, « [count] » remplace par n.
     */
    /**
     * Chemin interne depuis la racine de la langue servie
     * (window.Shopify.routes.root, qui finit par /) : un repli sans
     * window.routes ne perd plus le prefixe /fr.
     */
    cheminRacine(chemin) {
      const racine = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
      return racine.replace(/\/?$/, '/') + chemin;
    },

    pluralString(formes, n) {
      if (typeof formes === 'string') return formes.replace('[count]', n);
      const tpl = (formes && (formes[this.pluralForm(n)] || formes.other)) || '';
      return tpl.replace('[count]', n);
    },

    /**
     * Formate un montant en centimes comme la boutique l'affiche.
     * Modele prefere : l'echantillon rendu par Liquid dans la devise AFFICHEE
     * (ThemeData.moneySample = {{ 123456 | money }}), dont on deduit symbole,
     * separateurs et decimales. Le money_format brut ne connait que la devise
     * de base : sur un prix converti par Markets il aurait ecrit « € » devant
     * des dollars. Repli sur ce format si l'echantillon manque.
     */
    formatMoney(cents) {
      if (typeof cents === 'string') cents = cents.replace('.', '');
      const value = Number(cents) || 0;

      const pattern = utils.moneyPattern();
      if (pattern) {
        const parts = (value / 100).toFixed(pattern.decimals).split('.');
        const grouped = parts[0].replace(/(\d)(?=(\d\d\d)+(?!\d))/g, '$1' + pattern.thousands);
        const number = parts[1] !== undefined ? grouped + pattern.decimal + parts[1] : grouped;
        return pattern.prefix + number + pattern.suffix;
      }

      const format = themeData.moneyFormat || '${{amount}}';
      const placeholder = /\{\{\s*(\w+)\s*\}\}/;

      function group(number, precision, thousands, decimal) {
        const fixed = (number / 100.0).toFixed(precision);
        const parts = fixed.split('.');
        const int = parts[0].replace(/(\d)(?=(\d\d\d)+(?!\d))/g, '$1' + thousands);
        const dec = parts[1] ? decimal + parts[1] : '';
        return int + dec;
      }

      const match = format.match(placeholder);
      if (!match) return format;

      let formatted;
      switch (match[1]) {
        case 'amount':
          formatted = group(value, 2, ',', '.');
          break;
        case 'amount_no_decimals':
          formatted = group(value, 0, ',', '.');
          break;
        case 'amount_with_comma_separator':
          formatted = group(value, 2, '.', ',');
          break;
        case 'amount_with_space_separator':
          // Espace fine insecable (U+202F, CLDR) : le prix ne se coupe pas en fin de ligne.
          formatted = group(value, 2, '\u202f', ',');
          break;
        case 'amount_no_decimals_with_comma_separator':
          formatted = group(value, 0, '.', ',');
          break;
        case 'amount_no_decimals_with_space_separator':
          formatted = group(value, 0, '\u202f', '');
          break;
        default:
          formatted = group(value, 2, ',', '.');
      }
      return format.replace(placeholder, formatted);
    },

    /**
     * Deduit de l'echantillon (1 234,56 rendu par Liquid) le prefixe (symbole),
     * le suffixe, le separateur de milliers, celui des decimales et leur nombre.
     * Calcule une fois ; null si l'echantillon manque ou n'est pas lisible.
     */
    moneyPattern() {
      if (utils._moneyPattern !== undefined) return utils._moneyPattern;
      const sample = themeData.moneySample;
      const match = typeof sample === 'string' ? sample.match(/\d[\d.,'\u00a0\u202f ]*\d|\d/) : null;
      if (!match) {
        utils._moneyPattern = null;
        return null;
      }
      const digits = match[0];
      const dec = digits.match(/([.,])(\d{2})$/);
      const decimals = dec ? 2 : 0;
      const intDigits = dec ? digits.slice(0, -3) : digits;
      const thousandsMatch = intDigits.match(/[^\d]/);
      utils._moneyPattern = {
        prefix: sample.slice(0, match.index),
        suffix: sample.slice(match.index + digits.length),
        decimal: dec ? dec[1] : '',
        decimals: decimals,
        thousands: thousandsMatch ? thousandsMatch[0] : ''
      };
      return utils._moneyPattern;
    },

    /** Remplace [token] dans une chaine traduite. */
    interpolate(str, token, value) {
      return (str || '').replace('[' + token + ']', value);
    },

    /**
     * Prefixe un chemin de la boutique avec la locale affichee : routes.root_url
     * vaut « / » dans la langue principale et « /en » (sans barre finale) ailleurs.
     * Sans lui, une fiche chargee depuis /en revenait dans la langue par defaut.
     */
    localizedPath(path) {
      const root = (routes.root_url || '/').replace(/\/$/, '');
      return root + path;
    },

    /**
     * Recupere une ou plusieurs sections rendues par Shopify.
     * C'est ce qui permet de re-rendre le panier apres une mutation AJAX.
     */
    async fetchSections(sectionNames) {
      const url = `${window.location.pathname}?sections=${sectionNames.join(',')}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Section rendering failed: ${response.status}`);
      return response.json();
    },

    /**
     * Piege le focus dans un conteneur ouvert (drawer, modale).
     *
     * Le piege est pose au niveau du document (phase de capture) et non sur le
     * conteneur : un overlay tiers insere apres le drawer dans le DOM (banniere
     * de consentement Shopify, widget de chat, barre d'apercu) reste sinon dans
     * l'ordre de tabulation et le focus s'en echappe des la premiere touche Tab.
     * Un garde `focusin` rattrape en plus tout focus pose hors du dialogue,
     * quelle qu'en soit l'origine (clic, script tiers, autofocus).
     */
    /**
     * Pose ou retire la semantique de fenetre modale sur un panneau.
     *
     * Elle n'est vraie que pendant l'ouverture : les filtres de collection
     * sont une colonne ordinaire sur bureau, le menu mobile est un <nav> hors
     * mobile. Un role="dialog" ecrit en dur dans le balisage mentirait donc la
     * moitie du temps — il est pose a l'ouverture et retire a la fermeture.
     */
    /**
     * Le message d'erreur le plus precis que renvoie l'API panier.
     *
     * Les points d'entree ne repondent pas de la meme facon : /cart/add.js et
     * /cart/change.js donnent « message » et « description », alors que
     * /cart/change (sans .js) ne donne que « errors », chaine ou objet
     * { champ: [messages] }. Sans lire « errors », le theme affichait son
     * message generique a la place de celui de Shopify (mesure : depassement
     * de stock).
     */
    /**
     * Lit la reponse d'un appel au panier SANS supposer qu'elle est du JSON.
     *
     * Shopify peut repondre une PAGE HTML : protection anti-robot, 5xx, limite
     * de requetes. response.json() levait alors une SyntaxError AVANT le test
     * response.ok, donc la branche d'erreur du panier n'etait jamais atteinte :
     * le client ne voyait ni message ni rafraichissement, sa ligne gardait la
     * quantite refusee, et il ne restait qu'un « Unexpected token '<' » dans la
     * console (mesure du 23/10/2026 sur le thème d'essai, appel a /cart/change).
     * On rend null quand le corps n'est pas du JSON : messageErreurPanier
     * retombe sur son message par defaut et l'appelant traite le cas comme
     * n'importe quelle erreur de panier.
     * @param {Response} response - La reponse de l'appel au panier.
     * @returns {Promise<object|null>} Le corps en objet, ou null.
     */
    async lireJsonPanier(response) {
      let brut = '';
      try {
        brut = await response.text();
      } catch (error) {
        return null;
      }
      if (!brut) return null;
      try {
        return JSON.parse(brut);
      } catch (error) {
        return null;
      }
    },

    messageErreurPanier(data, repli) {
      const defaut = repli || strings.cartError;
      if (!data) return defaut;
      if (typeof data.description === 'string' && data.description) return data.description;
      if (typeof data.message === 'string' && data.message && data.message !== 'Cart Error') return data.message;
      const e = data.errors;
      if (typeof e === 'string' && e) return e;
      if (e && typeof e === 'object') {
        const premier = Object.values(e).flat().find((m) => typeof m === 'string' && m);
        if (premier) return premier;
      }
      return defaut;
    },

    /**
     * Pose role=dialog et aria-modal le temps de l'ouverture. Un role DECLARE
     * dans le gabarit (overlay de recherche) n'est ni repose ni retire : sans
     * cette garde, la fermeture enlevait un role dont depend son aria-label.
     * Le tiroir de filtres, lui, n'est un dialogue qu'en mobile : il n'en
     * declare pas, et le garde donc seulement pendant l'ouverture.
     * @param {HTMLElement} container
     * @param {boolean} on
     */
    setDialog(container, on) {
      if (!container) return;
      if (on) {
        if (!container.hasAttribute('role')) {
          container.setAttribute('role', 'dialog');
          container.dataset.dialogRolePose = 'true';
        }
        if (!container.hasAttribute('aria-modal')) {
          container.dataset.dialogModalPose = 'true';
        }
        container.setAttribute('aria-modal', 'true');
      } else {
        if (container.dataset.dialogRolePose === 'true') {
          container.removeAttribute('role');
          delete container.dataset.dialogRolePose;
        }
        // Un aria-modal declare dans le balisage reste : seul celui que ce
        // script a pose est retire (le panneau de filtres n'est modal qu'en tiroir).
        if (container.dataset.dialogModalPose === 'true') {
          container.removeAttribute('aria-modal');
          delete container.dataset.dialogModalPose;
        }
      }
    },

    /** Calques qui piegent le focus, du plus ancien au plus recent. */
    focusTraps: [],

    /**
     * Vrai quand ce calque est celui du dessus, donc celui qu'Echap doit
     * fermer. UN SEUL ECHAP NE DESCEND QUE D'UN CRAN : chaque calque ecoute
     * Echap sur document, donc sans ce test ils se fermaient tous ensemble —
     * 4 releves « superposes-echap-multiple » sur button.mini-cart__close
     * (mesure d'interactions.cjs, 26/10/2026). Quand aucun piege n'est pose,
     * le calque repond comme avant.
     * @param {Element} [conteneur] Le calque qui veut repondre a Echap.
     * @returns {boolean}
     */
    echapPourMoi(conteneur) {
      const pile = utils.focusTraps;
      if (!pile.length) return true;
      if (!conteneur) return false;
      return pile[pile.length - 1] === conteneur;
    },

    trapFocus(container, firstFocus) {
      // Une reouverture ne doit pas empiler un second piege sur le premier.
      utils.releaseFocus(container);

      // PILE DE CALQUES. Deux pieges actifs en meme temps s'arrachaient le
      // focus : chacun ecoute focusin en capture et ramene le focus dans SON
      // conteneur, donc le focusin de l'un declenche celui de l'autre, sans
      // fin (mesure de l'audit de parcours 1.8.1 : 1 148 « Maximum call stack
      // size exceeded », 20 Tab en 1 115 ms au lieu de 70, focus gele sur le
      // bouton de fermeture du menu, et un seul Echap refermant les deux
      // calques). Les pieges sont donc empiles et seul CELUI DU DESSUS agit ;
      // les autres restent en place et reprennent la main des qu'il est libere.
      utils.focusTraps.push(container);
      const estDuDessus = () => utils.focusTraps[utils.focusTraps.length - 1] === container;

      const selector =
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

      /**
       * Elements reellement atteignables : rendus, non caches, non retires de
       * l'ordre de tabulation, et hors sous-arbre aria-hidden (le voile/scrim
       * n'est de toute facon pas dans le conteneur).
       */
      const focusable = () =>
        Array.from(container.querySelectorAll(selector)).filter((el) => {
          if (el.getClientRects().length === 0) return false;
          if (el.hasAttribute('hidden') || el.hasAttribute('disabled')) return false;
          if (el.getAttribute('aria-hidden') === 'true') return false;
          if (el.tabIndex < 0) return false;
          if (el.closest('[aria-hidden="true"]') && el.closest('[aria-hidden="true"]') !== container) return false;
          return true;
        });

      const fallback = () => {
        if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
        container.focus();
      };

      const keydown = (e) => {
        if (e.key !== 'Tab') return;
        // Conteneur remplace/retire par un re-rendu : le piege n'a plus d'objet.
        if (!container.isConnected) {
          utils.releaseFocus(container);
          return;
        }
        if (!estDuDessus()) return;
        const items = focusable();
        if (!items.length) {
          e.preventDefault();
          fallback();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        // Focus hors du dialogue (overlay tiers, body apres un re-rendu) :
        // on le ramene dans le panneau au lieu de laisser filer la tabulation.
        if (!container.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && (active === first || active === container)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      };

      const focusin = (e) => {
        if (!container.isConnected) {
          utils.releaseFocus(container);
          return;
        }
        if (!estDuDessus()) return;
        if (container.contains(e.target)) return;
        const items = focusable();
        if (items.length) items[0].focus();
        else fallback();
      };

      // Capture : on passe avant les gestionnaires des overlays tiers.
      document.addEventListener('keydown', keydown, true);
      document.addEventListener('focusin', focusin, true);
      container._releaseFocusTrap = () => {
        document.removeEventListener('keydown', keydown, true);
        document.removeEventListener('focusin', focusin, true);
      };

      // Deplacement du focus dans le dialogue. Un seul frame ne suffit pas :
      // a t=0 les transitions de visibility heritees ne sont pas encore
      // resolues et l'element n'est pas encore focusable. On reessaie sur
      // quelques frames, puis on se rabat sur le conteneur lui-meme pour que
      // le focus quitte toujours le declencheur.
      let attempts = 0;
      const placeFocus = () => {
        // Deja pose (ou deplace par l'utilisateur) : on ne vole pas le focus.
        if (attempts > 0 && container.contains(document.activeElement)) return;
        const items = focusable();
        const wanted = firstFocus && items.indexOf(firstFocus) !== -1 ? firstFocus : items[0];
        if (wanted) {
          wanted.focus();
          if (container.contains(document.activeElement)) return;
        }
        if (++attempts < 8) {
          requestAnimationFrame(placeFocus);
          return;
        }
        fallback();
      };
      placeFocus();
      requestAnimationFrame(placeFocus);
    },

    releaseFocus(container) {
      if (!container) return;
      // On depile ce calque : le piege du dessous, toujours en place, reprend
      // la main au prochain focusin.
      const rang = utils.focusTraps.lastIndexOf(container);
      if (rang !== -1) utils.focusTraps.splice(rang, 1);
      if (container._releaseFocusTrap) {
        container._releaseFocusTrap();
        delete container._releaseFocusTrap;
      }
    },

    /**
     * Rend le focus au declencheur d'un dialogue. Si rien d'utile n'avait le
     * focus a l'ouverture (clic souris sous Safari, ouverture par script), on
     * retombe sur le bouton qui ouvre ce dialogue : jamais sur un champ devenu
     * invisible.
     */
    focusBack(candidate, fallbackSelector) {
      // Un element present mais invisible (visibility: hidden) refuse le focus sans
      // erreur : on verifie que le focus a pris, sinon on se rabat sur le bouton.
      const tryFocus = (el) => {
        if (!el || el === document.body || el === document.documentElement) return false;
        if (!el.isConnected || el.disabled || el.getClientRects().length === 0) return false;
        if (typeof el.focus !== 'function') return false;
        el.focus();
        return document.activeElement === el;
      };
      if (tryFocus(candidate)) return;
      tryFocus(document.querySelector(fallbackSelector));
    },

    lockScroll(lock) {
      document.body.style.overflow = lock ? 'hidden' : '';
    }
  };

  // ============================================
  // NOTIFICATIONS
  // ============================================
  const Notify = {
    /**
     * La region live est posee par layout/theme.liquid des le chargement.
     * On ne la cree ici qu'en secours (page sans layout, apercu partiel) et,
     * dans ce cas, on differe l'insertion du texte d'un tick : un conteneur
     * aria-live cree et rempli dans le meme tick n'est pas annonce.
     */
    region() {
      let region = document.getElementById('ThemeNotifications');
      if (region) return { region, fresh: false };
      region = document.createElement('div');
      region.id = 'ThemeNotifications';
      region.className = 'theme-notifications';
      region.setAttribute('role', 'status');
      region.setAttribute('aria-live', 'polite');
      region.setAttribute('aria-atomic', 'false');
      document.body.appendChild(region);
      return { region, fresh: true };
    },

    /**
     * Region d'ALERTE pour les erreurs (role="alert") : celle du tiroir ouvert
     * ou de la page panier quand elle existe, sinon celle de la page. Un
     * succes reste une annonce polie (role="status"), une erreur interrompt.
     */
    alertRegion() {
      return (
        document.querySelector('[data-mini-cart].is-open [data-cart-alert]') ||
        document.querySelector('[data-cart-section] [data-cart-alert]') ||
        document.getElementById('ThemeAlerts')
      );
    },

    show(message, type) {
      if (!message) return;
      const { region, fresh } = this.region();
      const note = document.createElement('div');
      note.className = 'theme-notification' + (type === 'error' ? ' theme-notification--error' : '');
      const alerte = type === 'error' ? this.alertRegion() : null;
      if (alerte) {
        // L'erreur s'annonce par la region d'alerte ; la vignette visible
        // n'est pas lue une seconde fois par la region polie.
        note.setAttribute('aria-hidden', 'true');
        alerte.textContent = '';
        window.requestAnimationFrame(() => {
          alerte.textContent = message;
        });
      }
      const emit = () => {
        // textContent pose APRES l'insertion du noeud : le lecteur d'ecran voit
        // une mutation de la region deja observee, donc une annonce reelle.
        region.appendChild(note);
        if (type === 'error') {
          // UNE ERREUR NE S'EFFACE PAS SEULE : elle reste jusqu'a ce que le
          // visiteur la ferme (bouton nomme), le temps de la lire et d'agir.
          const texte = document.createElement('span');
          texte.textContent = message;
          const fermer = document.createElement('button');
          fermer.type = 'button';
          fermer.className = 'theme-notification__close';
          if (strings.dismissMessage) fermer.setAttribute('aria-label', strings.dismissMessage);
          fermer.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="M18 6 6 18M6 6l12 12"/></svg>';
          fermer.addEventListener('click', () => note.remove());
          note.append(texte, fermer);
          return;
        }
        note.textContent = message;
        // 6 s et non 2,6 : un message de confirmation doit pouvoir etre lu en
        // entier (le francais est plus long que l'anglais).
        setTimeout(() => {
          note.classList.add('is-leaving');
          setTimeout(() => note.remove(), 300);
        }, 6000);
      };
      if (fresh) setTimeout(emit, 50);
      else emit();
    }
  };

  // ============================================
  // WISHLIST
  // ============================================
  // Ce qui peut recevoir le focus pose par le script : jamais un element
  // sorti du cycle de tabulation ou cache aux lecteurs d'ecran.
  const FOCUSABLE_SHOWN =
    'a[href]:not([tabindex="-1"]):not([aria-hidden="true"]), button:not([tabindex="-1"]):not([aria-hidden="true"]):not([disabled])';

  const Wishlist = {
    STORAGE_KEY: 'lumiere_wishlist',
    items: [],

    init() {
      this.load();
      if (!this.bound) {
        this.bindEvents();
        this.bound = true;
      }
      this.updateUI();
    },

    load() {
      try {
        const stored = localStorage.getItem(this.STORAGE_KEY);
        const parsed = stored ? JSON.parse(stored) : [];
        this.items = Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        this.items = [];
      }
    },

    save() {
      try {
        localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.items));
      } catch (e) {
        /* quota depasse ou mode prive : on garde l'etat en memoire */
      }
    },

    has(id) {
      return this.items.some((item) => String(item.id) === String(id));
    },

    toggle(id, handle) {
      if (this.has(id)) {
        this.items = this.items.filter((item) => String(item.id) !== String(id));
        // Le retrait se dit comme l'ajout (region role=status des notifications).
        Notify.show(strings.wishlistRemoved);
      } else {
        this.items.push({ id: String(id), handle: handle });
        Notify.show(strings.wishlistAdded);
      }
      this.save();
      this.updateUI();
    },

    clear() {
      this.items = [];
      this.save();
      const status = document.querySelector('[data-wishlist-status]');
      if (status) status.textContent = '';
      Notify.show(strings.wishlistCleared);
      this.updateUI();
    },

    bindEvents() {
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-wishlist-btn]');
        if (btn) {
          e.preventDefault();
          e.stopPropagation();
          this.toggle(btn.dataset.productId, btn.dataset.productHandle);
          return;
        }
        if (e.target.closest('[data-wishlist-clear]')) {
          const dialog = document.querySelector('[data-wishlist-confirm]');
          if (dialog && typeof dialog.showModal === 'function') {
            dialog.showModal();
            dialog.querySelector('[data-wishlist-confirm-no]')?.focus();
          }
          return;
        }
        if (e.target.closest('[data-wishlist-confirm-yes]')) {
          e.target.closest('dialog')?.close();
          this.clear();
          return;
        }
        if (e.target.closest('[data-wishlist-confirm-no]')) {
          e.target.closest('dialog')?.close();
          return;
        }
        if (e.target.closest('[data-wishlist-share]')) this.share();
      });
    },

    refreshControls() {
      document.querySelectorAll('[data-wishlist-btn]').forEach((btn) => {
        const active = this.has(btn.dataset.productId);
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        const label = active ? btn.dataset.labelRemove : btn.dataset.labelAdd;
        if (label) btn.setAttribute('aria-label', label);
      });

      document.querySelectorAll('[data-wishlist-count]').forEach((el) => {
        el.textContent = this.items.length;
        el.hidden = this.items.length === 0;
      });

      // Pluriel : les deux formes arrivent du Liquid en data-*, utils tranche
      // avec la regle de la langue (voir utils.pluralTemplate).
      document.querySelectorAll('[data-wishlist-count-text]').forEach((el) => {
        el.textContent = utils.pluralTemplate(el, this.items.length);
      });
    },

    updateUI() {
      this.refreshControls();

      const grid = document.querySelector('[data-wishlist-grid]');
      if (!grid) return;

      const empty = document.querySelector('[data-wishlist-empty]');
      const actions = document.querySelector('[data-wishlist-actions]');

      if (this.items.length === 0) {
        // FOCUS GARDE. « Vider les favoris » et le coeur de la derniere carte
        // disparaissent avec ce qu'on cache ici : le focus retombait sur
        // <body> (audit d'accessibilite 1.9.9). S'il etait dans la grille ou
        // dans les actions, il passe au lien du bloc « liste vide ».
        const active = document.activeElement;
        const hadFocus =
          Boolean(active) && (grid.contains(active) || Boolean(actions && actions.contains(active)));
        grid.hidden = true;
        grid.innerHTML = '';
        // Le bloc vide occupait deja sa place (data-reserving, visibility:
        // hidden) : on ne fait que le rendre visible, donc rien ne bouge.
        if (empty) {
          empty.removeAttribute('data-reserving');
          empty.hidden = false;
        }
        if (actions) actions.hidden = true;
        if (hadFocus && empty) {
          const target = empty.querySelector(FOCUSABLE_SHOWN);
          if (target) target.focus();
        }
        return;
      }

      grid.hidden = false;
      if (empty) {
        empty.hidden = true;
        empty.removeAttribute('data-reserving');
      }
      if (actions) actions.hidden = false;
      this.render(grid);
    },

    async render(container) {
      // RENDUS CONCURRENTS. Un rendu lance avant un changement de liste peut
      // repondre apres lui : sans jeton il reinjecte des cartes perimees, et
      // une liste videe gardait sa carte a l'ecran (mesure de l'audit de
      // parcours 1.8.1). Le dernier rendu lance est le seul a pouvoir ecrire,
      // et les requetes du precedent sont abandonnees.
      this.renderToken = (this.renderToken || 0) + 1;
      const token = this.renderToken;
      if (this.renderAbort) this.renderAbort.abort();
      const abort = new AbortController();
      this.renderAbort = abort;

      const cards = await Promise.all(
        this.items.map(async (item) => {
          try {
            // Carte rendue par sections/product-card-view.liquid (API de
            // rendu de section), au lieu de l'ancien gabarit Liquid ?view=card.
            const url = new URL(utils.localizedPath(`/products/${item.handle}`), window.location.origin);
            url.searchParams.set('section_id', 'product-card-view');
            const res = await fetch(url.toString(), {
              signal: abort.signal,
            });
            // 404 : le produit n'existe plus. Tout autre refus (reseau,
            // serveur) est un echec de chargement, le favori reste en liste.
            if (res.status === 404) return { gone: item };
            if (!res.ok) return { failed: true };
            const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
            const section = doc.querySelector('.shopify-section');
            return { html: section ? section.innerHTML : doc.body.innerHTML };
          } catch (e) {
            return { failed: true };
          }
        })
      );

      if (token !== this.renderToken) return;

      // ECHEC DIT, COMPTE JUSTE. Les reponses en echec etaient jetees sans un
      // mot : la grille se vidait, le pied remontait et la page annoncait
      // toujours « 2 articles » (mesure de l'audit de parcours 1.9.7, reseau
      // coupe puis favori dont le produit a disparu). Un favori disparu sort
      // de la liste, et chaque cas se dit dans la region role=status de la
      // section (sections/wishlist.liquid).
      const gone = cards.filter((card) => card.gone).map((card) => card.gone);
      const failed = cards.filter((card) => card.failed).length;
      if (gone.length > 0) {
        this.items = this.items.filter((item) => !gone.includes(item));
        this.save();
      }

      const status = document.querySelector('[data-wishlist-status]');
      if (status) {
        const messages = [];
        if (gone.length > 0) messages.push(utils.pluralTemplate(status, gone.length));
        if (failed > 0 && status.dataset.error) messages.push(status.dataset.error);
        status.textContent = messages.join(' ');
      }

      if (this.items.length === 0) {
        this.updateUI();
        return;
      }
      // Meme regle quand il reste des favoris : la carte dont on vient de
      // retirer le coeur est remplacee, le focus passe a la premiere carte.
      const refocus = container.contains(document.activeElement);
      container.innerHTML = cards.map((card) => card.html || '').join('');
      if (refocus) {
        // Le lien nomme de la carte, jamais son lien d'image (aria-hidden,
        // tabindex -1), qui est le premier du DOM (audit d'accessibilite 1.9.10).
        const target =
          container.querySelector('.product-card__link') || container.querySelector(FOCUSABLE_SHOWN);
        if (target) target.focus();
      }

      // LES CONTROLES, PAS updateUI(). Les cartes qu'on vient d'injecter
      // portent leurs propres [data-wishlist-btn], qu'il faut remettre a
      // jour ; mais appeler updateUI() ici le faisait rappeler render(), qui
      // rappelait updateUI() : boucle sans fin, 206 requetes de cartes en
      // 15 s sur la page des favoris et aucun calme reseau en 90 s (mesure de
      // l'audit de parcours 1.8.1 ; defaut present depuis c123b83, declenche
      // par le seul fait d'arriver sur la page avec un favori en stockage).
      this.refreshControls();
    },

    async share() {
      const text = utils.pluralString(strings.wishlistShareText, this.items.length);
      const data = { title: strings.wishlistShareTitle, text: text, url: window.location.href };

      if (navigator.share) {
        try {
          await navigator.share(data);
          return;
        } catch (err) {
          // L'utilisateur a annule le partage : on ne bascule pas sur la copie.
          if (err && err.name === 'AbortError') return;
        }
      }
      this.copy(window.location.href);
    },

    copy(text) {
      if (!navigator.clipboard) return;
      navigator.clipboard
        .writeText(text)
        .then(() => Notify.show(strings.linkCopied))
        .catch(() => Notify.show(strings.linkCopyError, 'error'));
    }
  };

  // ============================================
  // PANIER AJAX
  // ============================================
  // ============================================
  // RETOUR DU NAVIGATEUR ET CALQUES
  // ============================================
  /**
   * Le bouton Retour ferme le calque ouvert (tiroir panier, apercu rapide,
   * tiroir des filtres) au lieu de quitter la page : chaque ouverture pose
   * une entree d'historique, Retour la retire et ferme le calque. Fermer par
   * le bouton, Echap ou le voile retire l'entree a son tour. Rien dans
   * l'editeur de theme, qui gere lui-meme son apercu.
   */
  const HistoryOverlay = {
    stack: [],
    actif() {
      return !(window.Shopify && window.Shopify.designMode);
    },
    init() {
      if (this.bound || !this.actif()) return;
      this.bound = true;
      window.addEventListener('popstate', () => {
        if (this.ignorer > 0) {
          this.ignorer -= 1;
          this.remettreFocus();
          return;
        }
        const haut = this.stack.pop();
        if (!haut) return;
        this.fermeture = true;
        try {
          haut.fermer();
        } finally {
          this.fermeture = false;
        }
      });
    },
    ouvert(nom, fermer) {
      if (!this.actif()) return;
      this.init();
      if (this.stack.some((c) => c.nom === nom)) return;
      this.stack.push({ nom, fermer });
      window.history.pushState(Object.assign({}, window.history.state, { kioskCalque: nom }), '');
    },
    ferme(nom) {
      if (!this.actif() || this.fermeture) return;
      const rang = this.stack.findIndex((c) => c.nom === nom);
      if (rang < 0) return;
      this.stack.splice(rang, 1);
      if (window.history.state && window.history.state.kioskCalque === nom) {
        this.ignorer = (this.ignorer || 0) + 1;
        // Le focus que la fermeture pose (le declencheur), lu une fois la
        // fermeture finie : le retour dans l'historique peut le deplacer.
        this.focusVoulu = null;
        queueMicrotask(() => {
          this.focusVoulu = document.activeElement;
        });
        window.history.back();
      }
    },
    /**
     * Apres un lien d'evitement, l'entree d'historique porte #MainContent : en
     * y revenant, Chrome met le focus sur <main> (cible focalisable de
     * l'ancre), juste apres popstate, et le declencheur du calque le perdait
     * (mesure 1.10.1-67a469b : tiroir et filtres fermes par Echap, focus sur
     * main#MainContent, WCAG 2.4.3). On le remet, sans faire defiler.
     */
    remettreFocus() {
      const voulu = this.focusVoulu;
      this.focusVoulu = null;
      if (!voulu || voulu === document.body || !voulu.focus) return;
      const remettre = () => {
        if (voulu.isConnected && document.activeElement !== voulu) voulu.focus({ preventScroll: true });
      };
      setTimeout(remettre, 0);
      requestAnimationFrame(remettre);
    }
  };

  /**
   * Degage de dessous les elements colles en haut (en-tete, barre de tri et
   * de filtres de la collection) l'element qui prend le focus au clavier.
   * scroll-padding-top suffit quand le navigateur DOIT defiler pour amener
   * l'element dans la fenetre ; quand il y est deja mais sous une barre
   * collee, aucun defilement n'a lieu (meme cas que le bandeau de marche en
   * bas, voir gardeFocus). Mesure 1.10.1-67a469b : boutons d'apercu et de
   * favoris des cartes caches sous la barre de la collection au Tab, de 320 a
   * 400 % (WCAG 2.4.11).
   */
  const FocusCollant = {
    collants: new Set(),
    surveiller(el) {
      if (!el) return;
      this.collants.add(el);
      if (this.lie) return;
      this.lie = true;
      document.addEventListener('focusin', (e) => {
        const cible = e.target;
        if (!cible || !cible.getBoundingClientRect) return;
        try {
          if (!cible.matches(':focus-visible')) return;
        } catch (err) {
          // :focus-visible non reconnu : on continue.
        }
        // Deux images : le navigateur fait d'abord SON defilement d'amenee.
        requestAnimationFrame(() => requestAnimationFrame(() => this.degager(cible)));
      });
    },
    degager(cible) {
      if (document.activeElement !== cible) return;
      // Un element d'un calque fixe (tiroir, fenetre) n'est pas sous la page.
      for (let x = cible; x && x !== document.body; x = x.parentElement) {
        if (getComputedStyle(x).position === 'fixed') return;
      }
      const boite = cible.getBoundingClientRect();
      let bas = 0;
      for (const el of [document.querySelector('.header'), ...this.collants]) {
        if (!el || !el.isConnected || el.contains(cible)) continue;
        const style = getComputedStyle(el);
        if (style.position !== 'sticky' && style.position !== 'fixed') continue;
        const r = el.getBoundingClientRect();
        if (!r.height || r.bottom <= 0) continue;
        // Une barre collante encore a sa place dans la page n'est pas collee.
        if (r.top > (parseFloat(style.top) || 0) + 1) continue;
        if (r.right <= boite.left || r.left >= boite.right) continue;
        bas = Math.max(bas, r.bottom);
      }
      const cache = bas + MARGE_FOCUS_PX - boite.top;
      if (bas > 0 && cache > 0) window.scrollBy({ top: -cache, left: 0, behavior: 'auto' });
    }
  };

  // ============================================
  // EVENEMENTS ET ACTIONS STANDARD DE LA VITRINE
  // ============================================
  /**
   * Evenements standard de Shopify (shopify:page:view, product:view,
   * product:select, cart:view, cart:lines-update, cart:note-update,
   * cart:error, collection:view, collection:update, search:update) : les
   * classes viennent du module public de Shopify
   * (cdn.shopify.com/storefront/standard-events.js, celui que charge
   * standard-actions.js), importe a la demande. Les promesses passees aux
   * evenements ne sont jamais rejetees : un echec part en userErrors (un rejet
   * sans ecouteur serait une erreur de console). Sans le module (reseau,
   * bloqueur), la boutique marche comme avant, sans evenements.
   */
  const StdEvents = {
    URL: 'https://cdn.shopify.com/storefront/standard-events.js',

    charger() {
      if (!this.chargement) {
        this.chargement = import(this.URL)
          .then((m) => {
            this.m = m;
            if (window.customElements && !customElements.get('lumiere-view-event')) {
              customElements.define('lumiere-view-event', m.createViewEventElement());
            }
            return m;
          })
          .catch(() => null);
      }
      return this.chargement;
    },

    async emettre(cible, fabrique) {
      const m = await this.charger();
      if (!m) return null;
      let evenement = null;
      try {
        evenement = fabrique(m);
      } catch (error) {
        return null;
      }
      if (evenement) (cible && cible.isConnected ? cible : document).dispatchEvent(evenement);
      return evenement;
    },

    panier(json) {
      const m = this.m;
      if (!m || !json || !json.token) return null;
      try {
        return m.CartLinesUpdateEvent.createCartFromAjaxResponse(json);
      } catch (error) {
        return null;
      }
    },

    async panierActuel() {
      try {
        const reponse = await fetch(`${routes.cart_url || utils.cheminRacine('cart')}.js`, { headers: { Accept: 'application/json' } });
        return reponse.ok ? await reponse.json() : null;
      } catch (error) {
        return null;
      }
    },

    /** Promesse de resultat de panier, et sa fonction de reglement. */
    promesse() {
      let regler = () => {};
      const promise = new Promise((resolve) => {
        regler = resolve;
      });
      return {
        promise,
        regler: (json, message) => {
          const cart = this.panier(json);
          regler(message ? { cart, userErrors: [{ message }] } : { cart });
        }
      };
    },

    /** shopify:cart:lines-update ; rend la fonction qui regle sa promesse. */
    lignes(cible, action, context, lines) {
      const { promise, regler } = this.promesse();
      this.emettre(cible, (m) => new m.CartLinesUpdateEvent({ action, context, lines, promise }));
      return regler;
    },

    erreur(cible, message) {
      if (!message) return;
      this.emettre(cible, (m) => new m.CartErrorEvent({ error: String(message), code: 'INVALID' }));
    },

    /** Une fois par chargement : la page et, sur la page panier, le panier. */
    init() {
      if (this.pret) return;
      this.pret = true;
      this.charger();
      this.emettre(document, (m) => new m.PageViewEvent({
        page: { template: themeData.template || '', title: document.title, url: window.location.href }
      }));
      const json = document.querySelector('script[data-cart-json]');
      if (json) {
        let donnees = null;
        try {
          donnees = JSON.parse(json.textContent);
        } catch (error) {
          donnees = null;
        }
        this.emettre(json.closest('[data-cart-section]'), (m) => new m.CartViewEvent({
          context: 'page',
          cart: donnees && donnees.token ? m.CartViewEvent.createCartFromAjaxResponse(donnees) : null
        }));
      }
      this.mises();
      this.actions();
      // Le script des actions de Shopify peut arriver apres le notre.
      if (!this.actionsPretes) window.addEventListener('load', () => this.actions(), { once: true });
    },

    /**
     * Filtres, tri et recherche rechargent la page (formulaires GET) : la
     * page qui arrive emet shopify:collection:update ou shopify:search:update
     * avec les filtres de son adresse et le nombre de resultats qu'elle
     * affiche.
     */
    mises() {
      // Rien n'est ecrit dans le stockage du navigateur : la page d'ou l'on
      // vient (meme boutique) dit si cette page est une mise a jour. Meme
      // adresse avec d'autres filtres ou un autre tri (la page seule ne
      // compte pas) : collection:update ; arrivee sur la recherche avec une
      // requete : search:update.
      let precedente = null;
      try {
        precedente = document.referrer ? new URL(document.referrer) : null;
      } catch (error) {
        precedente = null;
      }
      if (!precedente || precedente.origin !== window.location.origin) return;
      const sansPage = (u) => {
        const p = new URLSearchParams(u.search);
        p.delete('page');
        p.sort();
        return p.toString();
      };
      const ici = new URL(window.location.href);
      const compteur = document.querySelector('[data-products-count]');
      const nombre = compteur ? parseInt(compteur.dataset.productsCount, 10) || 0 : 0;
      const collection = document.querySelector('[data-section-type="collection"][data-collection-handle]');
      const formulaire = document.querySelector('[data-filter-form]');
      if (collection) {
        if (precedente.pathname !== ici.pathname || sansPage(precedente) === sansPage(ici)) return;
        this.emettre(formulaire || collection, (m) => {
          const filtres = m.CollectionUpdateEvent.parseProductFilters();
          const tri = m.CollectionUpdateEvent.getSortKey();
          return new m.CollectionUpdateEvent(Object.assign(
            {
              collection: { id: collection.dataset.collectionId || null, handle: collection.dataset.collectionHandle, productsCount: nombre },
              promise: Promise.resolve({ productsCount: nombre })
            },
            filtres ? { productFilters: filtres } : {},
            tri ? { sortKey: tri } : {}
          ));
        });
        return;
      }
      if (themeData.template === 'search') {
        const requete = ici.searchParams.get('q') || '';
        if (!requete || (precedente.pathname === ici.pathname && sansPage(precedente) === sansPage(ici))) return;
        this.emettre(formulaire || document, (m) => {
          const filtres = m.SearchUpdateEvent.parseProductFilters();
          const tri = m.SearchUpdateEvent.getSortKey();
          return new m.SearchUpdateEvent({
            search: Object.assign({ query: requete }, filtres ? { productFilters: filtres } : {}, tri ? { sortKey: tri } : {}),
            promise: Promise.resolve({ totalCount: nombre })
          });
        });
      }
    },

    /**
     * Actions standard : Shopify.actions.updateCart met a jour le tiroir et
     * la page panier du theme au lieu de recharger la page, et
     * Shopify.actions.openCart ouvre le tiroir du theme.
     */
    actions() {
      const actions = window.Shopify && window.Shopify.actions;
      if (!actions) return;
      this.actionsPretes = true;
      if (actions.updateCart && typeof actions.updateCart.configure === 'function' && actions.updateCart.isDefault()) {
        actions.updateCart.configure({
          handler: async (defaut) => {
            const resultat = await defaut();
            await Cart.refresh();
            return resultat;
          }
        });
      }
      if (actions.openCart && typeof actions.openCart.configure === 'function' && actions.openCart.isDefault()) {
        actions.openCart.configure({
          handler: async (defaut) => {
            if (Cart.resolveDrawer()) {
              Cart.open();
              return;
            }
            await defaut();
          }
        });
      }
    }
  };

  const Cart = {
    state: { isOpen: false, isUpdating: false },
    lastFocus: null,

    init() {
      this.overlay = document.querySelector('[data-mini-cart-overlay]');
      this.drawer = document.querySelector('[data-mini-cart]');
      this.promouvoirDeclencheurs();
      if (!this.bound) {
        this.bindEvents();
        this.bound = true;
      }
    },

    /**
     * Le declencheur du tiroir reste un <a href> dans le HTML, pour que le
     * panier marche sans JavaScript. Mais des que le JS prend la main il
     * n'emmene plus nulle part : il ouvre une fenetre. Un lecteur d'ecran
     * annoncait donc « lien » pour quelque chose qui se comporte comme un
     * bouton (mesure d'interactions.cjs, code declencheur-lien, 2 releves sur
     * a.header__action--cart). On le promeut ici, au moment ou le JS le prend
     * en charge : le repli sans JavaScript garde son href intact.
     */
    promouvoirDeclencheurs() {
      if (!this.drawer) return;
      // Mesure 1.9.2 (interactions, declencheur-lien, 2 releves) : role="button"
      // pose sur le <a href> ne suffit pas, l'element reste un lien reel (clic
      // milieu, menu contextuel, « ouvrir dans un onglet »). Il est remplace par
      // un vrai <button>, qui garde classes, attributs et contenu.
      for (const el of document.querySelectorAll('a[data-cart-toggle]')) {
        const bouton = document.createElement('button');
        bouton.type = 'button';
        for (const attr of el.attributes) {
          if (attr.name === 'href' || attr.name === 'role') continue;
          bouton.setAttribute(attr.name, attr.value);
        }
        bouton.replaceChildren(...el.childNodes);
        const avaitLeFocus = document.activeElement === el;
        el.replaceWith(bouton);
        if (avaitLeFocus) bouton.focus();
      }
      for (const el of document.querySelectorAll('[data-cart-toggle]')) {
        el.setAttribute('aria-haspopup', 'dialog');
        el.setAttribute('aria-controls', this.drawer.id || 'MiniCart');
        el.setAttribute('aria-expanded', this.state.isOpen ? 'true' : 'false');
      }
    },

    /** Tient aria-expanded des declencheurs a jour avec l'etat du tiroir. */
    synchroniserDeclencheurs() {
      for (const el of document.querySelectorAll('[data-cart-toggle]')) {
        el.setAttribute('aria-expanded', this.state.isOpen ? 'true' : 'false');
      }
    },

    bindEvents() {
      document.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-cart-toggle]');
        if (toggle) {
          e.preventDefault();
          this.open(toggle);
          return;
        }

        if (e.target.closest('[data-mini-cart-close]') || e.target.closest('[data-mini-cart-overlay]')) {
          this.close();
          return;
        }

        const qtyBtn = e.target.closest('[data-qty-change]');
        if (qtyBtn) {
          e.preventDefault();
          const wrapper = qtyBtn.closest('.mini-cart__item-qty, .cart-items__qty');
          const input = wrapper && wrapper.querySelector('[data-qty-input]');
          if (!input) return;
          const next = parseInt(input.value, 10) + parseInt(qtyBtn.dataset.qtyChange, 10);
          if (next >= 0) {
            input.value = next;
            this.updateItem(qtyBtn.closest('[data-cart-item]'), next);
          }
          return;
        }

        const removeBtn = e.target.closest('[data-remove-item]');
        if (removeBtn) {
          e.preventDefault();
          this.updateItem(removeBtn.closest('[data-cart-item]'), 0);
          return;
        }

        const upsellBtn = e.target.closest('[data-upsell-add]');
        if (upsellBtn) {
          e.preventDefault();
          this.addByVariantId(upsellBtn.dataset.variantId, upsellBtn);
        }
      });

      document.addEventListener('change', (e) => {
        const input = e.target.closest('[data-qty-input]');
        if (!input) return;
        const value = Math.max(0, parseInt(input.value, 10) || 0);
        input.value = value;
        this.updateItem(input.closest('[data-cart-item]'), value);
      });

      // Note de commande : enregistree sur le panier des la saisie, pour partir
      // aussi depuis le formulaire du tiroir (qui ne contient pas le champ).
      document.addEventListener('change', (e) => {
        // Toute note de commande, d'ou qu'elle vienne : le champ du TIROIR est
        // hors de [data-cart-section], sa saisie n'etait donc jamais envoyee et
        // se perdait des qu'on ouvrait /cart.
        const note = e.target.closest('textarea[name="note"]');
        if (!note) return;
        // shopify:cart:note-update au debut de l'enregistrement, depuis le
        // champ (tiroir ou page panier) ; la promesse rend le panier enregistre.
        const { promise, regler } = StdEvents.promesse();
        const texteNote = note.value;
        StdEvents.emettre(note, (m) => new m.CartNoteUpdateEvent({
          context: note.closest('[data-mini-cart]') ? 'dialog' : 'cart',
          note: texteNote,
          promise
        }));
        fetch(routes.cart_update_url || utils.cheminRacine('cart/update'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ note: texteNote })
        })
          .then(async (reponse) => {
            if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);
            regler(await reponse.json().catch(() => null));
          })
          .catch(() => {
            regler(null, strings.cartError);
            StdEvents.erreur(note, strings.cartError);
            // L'ECHEC SE DIT, il ne s'avale pas.
            // Le « .catch(() => {}) » d'avant se justifiait par « la note part
            // de toute facon avec le formulaire de la page panier » : vrai sur
            // /cart, FAUX dans le tiroir, dont le champ n'a aucun formulaire de
            // repli. Mesure 1.7.2, requetes du panier coupees au navigateur :
            // la note etait perdue sans un mot ni une annonce, alors que
            // l'ajout au panier, lui, affichait bien son message. On passe donc
            // par la meme region live que les autres echecs du panier.
            Notify.show(strings.cartError, 'error');
          });
      });

      // Echap : on se fie a l'etat rendu (classe) plutot qu'au seul drapeau
      // interne, pour fermer meme si le tiroir a ete ouvert autrement.
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape' && e.key !== 'Esc') return;
          if (e.defaultPrevented) return;
          const drawer = this.drawer || document.querySelector('[data-mini-cart]');
          if (!this.state.isOpen && !drawer?.classList.contains('is-open')) return;
          if (!utils.echapPourMoi(drawer)) return;
          e.preventDefault();
          this.close();
        },
        true
      );

      document.addEventListener('submit', (e) => {
        const form = e.target.closest('[data-type="add-to-cart-form"]');
        if (form) {
          e.preventDefault();
          this.addItem(form);
        }
      });

      /**
       * Carte cadeau : les champs du destinataire ne s'affichent que si
       * l'acheteur coche « envoyer a quelqu'un d'autre ». La case porte le nom
       * exact attendu par Shopify, donc on ne la retire jamais du formulaire.
       */
      document.addEventListener('change', (e) => {
        const toggle = e.target.closest('[data-gift-card-toggle]');
        if (!toggle) return;
        const fields = toggle.closest('fieldset')?.querySelector('[data-gift-card-fields]');
        if (!fields) return;
        fields.hidden = !toggle.checked;
        // Champs actifs seulement quand la carte part a un destinataire :
        // desactives, ils ne bloquent pas l'envoi et ne partent pas vides.
        fields.querySelectorAll('input, textarea').forEach((field) => {
          field.disabled = !toggle.checked;
        });
      });

      // Compteur du message (200 caracteres au plus), annonce poliment.
      document.addEventListener('input', (e) => {
        const message = e.target.closest('[data-gift-card-message]');
        if (!message) return;
        const count = message.closest('[data-gift-card-fields]')?.querySelector('[data-gift-card-count]');
        if (!count) return;
        const left = Math.max(0, (Number(message.maxLength) || 200) - message.value.length);
        count.textContent = utils.pluralString(strings.charactersLeft, left);
      });

      /**
       * Retour arriere du navigateur : la page revient du cache (bfcache) telle
       * qu'elle etait AVANT l'ajout au panier, et le compteur de l'en-tete
       * affiche l'ancien nombre. On relit /cart.js et on re-rend le tiroir.
       */
      window.addEventListener('pageshow', (e) => {
        if (!e.persisted) return;
        this.refresh();
      });
    },

    /**
     * Toujours repartir du noeud REELLEMENT dans le document : une reference
     * mise en cache peut avoir ete detachee par un rendu Section Rendering API,
     * et le piege de focus se serait alors arme sur un tiroir fantome.
     * On supprime aussi les doublons eventuels : deux [data-mini-cart] dans le
     * DOM donnent deux dialogues et un ordre de tabulation imprevisible.
     */
    resolveDrawer() {
      const all = document.querySelectorAll('[data-mini-cart]');
      for (let i = 1; i < all.length; i += 1) all[i].remove();
      this.drawer = all[0] || null;
      const overlays = document.querySelectorAll('[data-mini-cart-overlay]');
      for (let i = 1; i < overlays.length; i += 1) overlays[i].remove();
      this.overlay = overlays[0] || null;
      return this.drawer;
    },

    open(trigger) {
      if (!this.resolveDrawer()) return;
      const active = document.activeElement;
      this.lastFocus =
        trigger ||
        (active && active !== document.body && active !== document.documentElement ? active : null) ||
        document.querySelector('[data-cart-toggle]');
      this.state.isOpen = true;
      this.drawer.classList.add('is-open');
      this.drawer.setAttribute('aria-hidden', 'false');
      this.overlay?.classList.add('is-visible');
      utils.lockScroll(true);
      utils.trapFocus(this.drawer, this.drawer.querySelector('[data-mini-cart-close]'));
      this.synchroniserDeclencheurs();
      HistoryOverlay.ouvert('panier', () => this.close());
      // shopify:cart:view, contexte dialog : une fois par ouverture.
      const tiroir = this.drawer;
      StdEvents.panierActuel()
        .then((json) => StdEvents.emettre(tiroir, (m) => new m.CartViewEvent({
          context: 'dialog',
          cart: json && json.token ? m.CartViewEvent.createCartFromAjaxResponse(json) : null
        })))
        .catch(() => {});
    },

    close() {
      if (!this.drawer) return;
      HistoryOverlay.ferme('panier');
      this.state.isOpen = false;
      this.drawer.classList.remove('is-open');
      this.drawer.setAttribute('aria-hidden', 'true');
      this.overlay?.classList.remove('is-visible');
      utils.lockScroll(false);
      utils.releaseFocus(this.drawer);
      this.synchroniserDeclencheurs();
      // Le declencheur peut avoir ete remplace par un re-rendu de section :
      // on retombe alors sur le bouton panier du header.
      const candidate = this.lastFocus;
      const usable =
        candidate &&
        candidate.isConnected &&
        candidate !== document.body &&
        candidate.getClientRects().length > 0 &&
        !candidate.disabled;
      const back = usable ? candidate : document.querySelector('[data-cart-toggle]') || document.querySelector('.header__action--cart');
      back?.focus();
      this.lastFocus = null;
    },

    /**
     * Sections a re-rendre apres une mutation du panier : le tiroir et, sur la
     * page panier, les sections lignes et recapitulatif (data-cart-section).
     */
    sectionsWanted() {
      const wanted = [];
      if (document.querySelector('[data-mini-cart]')) wanted.push('mini-cart');
      document.querySelectorAll('[data-cart-section][data-section-id]').forEach((el) => {
        const id = el.dataset.sectionId;
        if (id && wanted.indexOf(id) === -1) wanted.push(id);
      });
      return wanted;
    },

    /** Parametres a joindre a une requete du Cart API pour recevoir ces sections. */
    sectionsRequest() {
      return { sections: this.sectionsWanted(), sections_url: window.location.pathname };
    },

    /**
     * Re-rend tout ce qui affiche le panier. Exigence Theme Store : toutes les
     * lignes et le total se rafraichissent quand une quantite change, une ligne
     * supprimee disparait.
     *
     * Les sections sont de preference celles renvoyees par la requete de
     * mutation elle-meme (parametre `sections` du Cart API) : un GET
     * `?sections=` lance juste apres pouvait encore rendre l'ancien panier
     * (vu le 23/09/2026 : quantite 2 sur le serveur, ligne encore a 1).
     * Le compteur du header vient du panier renvoye par la mutation, sinon du
     * tiroir re-rendu, sinon de /cart.js.
     * @param {{sections?: Object, cart?: Object}} [fresh]
     * @returns {Promise<boolean>} true si l'affichage du panier a bien ete
     *   refait (sections re-rendues, ou compteurs remis d'apres un vrai
     *   panier). false quand le reseau a tout fait echouer : l'appelant doit
     *   alors defaire son affichage optimiste. Cette fonction ne LEVE pas —
     *   elle avalait donc son echec en silence, et le repli de l'appelant,
     *   place dans un catch, ne s'executait jamais (ALERTE N7 du parcours
     *   1.7.2, encore mesuree en 1.8.1 : champ a 3 pour un panier a 2).
     */
    async refresh(fresh) {
      let rafraichi = false;
      const focusMemo = this.rememberFocus();
      const wanted = this.sectionsWanted();
      let sections = fresh && fresh.sections && typeof fresh.sections === 'object' ? fresh.sections : null;
      if (wanted.length && (!sections || wanted.some((id) => !sections[id]))) {
        try {
          sections = await utils.fetchSections(wanted);
        } catch (e) {
          console.error('Could not refresh the cart:', e);
          sections = null;
        }
      }

      if (sections) {
        if (sections['mini-cart']) this.replaceDrawer(sections['mini-cart']);
        wanted
          .filter((id) => id !== 'mini-cart' && sections[id])
          .forEach((id) => this.replaceSection(id, sections[id]));
        rafraichi = true;
      }

      const cart = fresh && fresh.cart && typeof fresh.cart.item_count === 'number' ? fresh.cart : null;
      if (cart) {
        this.updateCounters(cart, !sections);
        rafraichi = true;
      } else if (sections && sections['mini-cart'] && this.countFromDrawer(sections['mini-cart']) !== null) {
        this.updateCounters({ item_count: this.countFromDrawer(sections['mini-cart']) }, false);
      } else {
        try {
          const res = await fetch(`${routes.cart_url || utils.cheminRacine('cart')}.js`);
          if (res.ok) {
            this.updateCounters(await res.json(), !sections);
            rafraichi = true;
          }
        } catch (e) {
          /* silencieux : les sections re-rendues font deja foi */
        }
      }

      this.resolveDrawer();
      const restored = this.restoreFocus(focusMemo);
      // innerHTML a remplace les elements focusables : on rearme le piege.
      if (this.drawer && this.state.isOpen) {
        utils.trapFocus(this.drawer, restored || this.drawer.querySelector('[data-mini-cart-close]'));
      }
      Wishlist.updateUI();
      return rafraichi;
    },

    /**
     * Defait l'affichage optimiste d'une ligne quand le panier n'a pas pu etre
     * re-rendu : le champ reprend la valeur que le serveur avait rendue, qui
     * est la derniere quantite connue du panier.
     * @param {Element} [itemEl] La ligne du panier touchee.
     */
    revertQuantity(itemEl) {
      // [data-qty-input] est l'attribut que portent les champs du tiroir et de
      // la page panier : le selecteur ne citait que [data-quantity-input], que
      // rien ne porte, et le tiroir gardait 3 pour un panier a 2 (mesure 1.9.2).
      const champ = itemEl && itemEl.querySelector('input[name="updates[]"], [data-qty-input]');
      if (champ && typeof champ.defaultValue === 'string') champ.value = champ.defaultValue;
    },

    /** Nombre d'articles lu dans le tiroir re-rendu (data-cart-item-count), sinon null. */
    countFromDrawer(markup) {
      const parsed = new DOMParser().parseFromString(markup, 'text/html');
      const el = parsed.querySelector('[data-cart-item-count]');
      if (!el) return null;
      const value = parseInt(el.getAttribute('data-cart-item-count'), 10);
      return Number.isNaN(value) ? null : value;
    },

    /** Remplace le contenu du tiroir en conservant son etat ouvert. */
    replaceDrawer(markup) {
      const parsed = new DOMParser().parseFromString(markup, 'text/html');
      const fresh = parsed.querySelector('[data-mini-cart]');
      const current = document.querySelector('[data-mini-cart]');
      if (!fresh || !current) return;
      const wasOpen = current.classList.contains('is-open');
      current.innerHTML = fresh.innerHTML;
      if (wasOpen) {
        current.classList.add('is-open');
        current.setAttribute('aria-hidden', 'false');
      }
    },

    /**
     * Remplace une section de la page panier par son rendu frais. Shopify la
     * renvoie avec son conteneur #shopify-section-<id> : on ne remplace que
     * l'interieur pour garder le conteneur en place.
     */
    replaceSection(id, markup) {
      const parsed = new DOMParser().parseFromString(markup, 'text/html');
      const wrapperId = `shopify-section-${id}`;
      let current = document.getElementById(wrapperId);
      const fresh = parsed.getElementById(wrapperId);
      // La note en cours de saisie n'est pas encore sur le serveur : on la garde.
      const typedNote = current && current.querySelector('textarea[name="note"]');
      const typed = typedNote ? typedNote.value : null;
      if (current && fresh) {
        current.innerHTML = fresh.innerHTML;
      } else {
        const currentRoot = document.querySelector(`[data-cart-section][data-section-id="${id}"]`);
        const freshRoot = parsed.querySelector(`[data-cart-section][data-section-id="${id}"]`);
        if (!currentRoot || !freshRoot) return;
        currentRoot.replaceWith(freshRoot);
        current = freshRoot;
      }
      if (typed !== null) {
        const freshNote = current.querySelector('textarea[name="note"]');
        if (freshNote && freshNote.value !== typed) freshNote.value = typed;
      }
    },

    /**
     * Le re-rendu detruit l'element qui avait le focus (bouton +/-, champ
     * quantite, supprimer). On memorise la ligne (cle) et la commande pour
     * reposer le focus au meme endroit ; a defaut sur la premiere quantite
     * restante ; a defaut sur le titre (panier vide) ou le bouton fermer.
     */
    rememberFocus() {
      const active = document.activeElement;
      if (!active || active === document.body) return null;
      const item = active.closest('[data-cart-item]');
      if (!item) return null;
      let control = null;
      if (active.matches('[data-qty-change]')) control = `[data-qty-change="${active.dataset.qtyChange}"]`;
      else if (active.matches('[data-qty-input]')) control = '[data-qty-input]';
      else if (active.matches('[data-remove-item]')) control = '[data-remove-item]';
      return { key: item.dataset.key, control, inDrawer: Boolean(active.closest('[data-mini-cart]')) };
    },

    restoreFocus(memo) {
      if (!memo) return null;
      const drawer = document.querySelector('[data-mini-cart]');
      const inDrawer = (el) => Boolean(drawer && drawer.contains(el));
      const pick = (selector) =>
        Array.from(document.querySelectorAll(selector)).find((el) => inDrawer(el) === memo.inDrawer) || null;

      let target = null;
      if (memo.key && memo.control) target = pick(`[data-cart-item][data-key="${memo.key}"] ${memo.control}`);
      if (!target) target = pick('[data-cart-item] [data-qty-input]');
      if (!target) {
        target = memo.inDrawer ? pick('[data-mini-cart-close]') : pick('.cart-items__title, .cart-items__empty-title');
        if (target && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      }
      if (!target) return null;
      target.focus({ preventScroll: true });
      return document.activeElement === target ? target : null;
    },

    /**
     * Compteurs du header. Les totaux ne sont reformates en JS qu'en secours
     * (re-rendu impossible) : le serveur les rend dans la devise affichee.
     */
    updateCounters(cart, withTotals) {
      document.querySelectorAll('[data-cart-count]').forEach((el) => {
        el.textContent = cart.item_count;
      });
      // Le compteur du lien panier n'est plus lui-meme une region live : il doit
      // compter dans le nom accessible du lien (WCAG 2.5.3, voir le commentaire
      // de sections/header.liquid). L'annonce passe donc par cette region,
      // placee hors du lien. Motif « vider puis ecrire » pour que l'annonce
      // reparte meme quand le texte ne change pas.
      document.querySelectorAll('[data-cart-count-announce]').forEach((el) => {
        const message = utils.pluralTemplate(el, cart.item_count);
        el.textContent = '';
        requestAnimationFrame(() => {
          el.textContent = message;
        });
      });
      document.querySelectorAll('[data-cart-count-text]').forEach((el) => {
        el.textContent = `(${cart.item_count})`;
      });
      if (!withTotals) return;
      // Le sous-total est le total AVANT remises, le total celui APRES : les
      // ecrire tous les deux avec cart.total_price donnait « Sous-total -
      // Remises != Total » des qu'un code promo etait applique.
      const sousTotal = utils.formatMoney(
        typeof cart.items_subtotal_price === 'number' ? cart.items_subtotal_price : cart.total_price
      );
      const total = utils.formatMoney(cart.total_price);
      document.querySelectorAll('[data-cart-subtotal]').forEach((el) => {
        el.textContent = sousTotal;
      });
      document.querySelectorAll('[data-cart-total]').forEach((el) => {
        el.textContent = total;
      });
    },

    async addItem(form) {
      const submitBtn = form.querySelector('[data-add-to-cart]');
      // Le bouton est desactive pendant la requete : le focus retombe sur
      // <body>. On memorise le declencheur maintenant pour pouvoir lui rendre
      // le focus a la fermeture du tiroir.
      const trigger = submitBtn || form;
      submitBtn?.classList.add('is-loading');
      submitBtn && (submitBtn.disabled = true);

      // shopify:cart:lines-update (ajout), depuis l'element produit.
      const donneesAjout = new FormData(form);
      const regler = StdEvents.lignes(
        form,
        'add',
        form.closest('[data-quick-view]') ? 'dialog' : 'product',
        [{ merchandiseId: String(donneesAjout.get('id') || ''), quantity: parseInt(donneesAjout.get('quantity'), 10) || 1 }]
      );
      let regle = false;

      try {
        const formData = new FormData(form);
        const wanted = this.sectionsRequest();
        formData.append('sections', wanted.sections.join(','));
        formData.append('sections_url', wanted.sections_url);
        const response = await fetch(routes.cart_add_url || utils.cheminRacine('cart/add'), {
          method: 'POST',
          headers: { Accept: 'application/javascript' },
          body: formData
        });
        const data = await utils.lireJsonPanier(response);

        if (!response.ok || !data) {
          const message = utils.messageErreurPanier(data, strings.cartAddError);
          if (!this.showFormError(form, data, message)) Notify.show(message, 'error');
          StdEvents.erreur(form, message);
          regler(null, message);
          regle = true;
          return;
        }

        this.clearFormError(form);
        await this.refresh({ sections: data.sections });
        StdEvents.panierActuel().then((json) => regler(json)).catch(() => regler(null));
        regle = true;
        // Ajout depuis l'apercu rapide : le panneau se ferme d'abord, et le
        // focus reviendra a la carte qui l'avait ouvert.
        let retour = trigger;
        if (form.closest('[data-quick-view]')) {
          retour = QuickView.lastFocus || trigger;
          QuickView.close();
        }
        this.open(retour);
        Notify.show(strings.cartAdded);
      } catch (error) {
        console.error('Could not add to cart:', error);
        Notify.show(strings.cartError, 'error');
        StdEvents.erreur(form, strings.cartError);
      } finally {
        submitBtn?.classList.remove('is-loading');
        submitBtn && (submitBtn.disabled = false);
        if (!regle) regler(null, strings.cartError);
      }
    },

    /**
     * Annonce un message dans la region d'alerte (tiroir ouvert, page panier,
     * ou la region de la page), sans doublon visible.
     */
    announceError(message) {
      const alerte = Notify.alertRegion();
      if (!alerte) return;
      alerte.textContent = '';
      window.requestAnimationFrame(() => {
        alerte.textContent = message;
      });
    },

    /**
     * Erreur d'une ligne du panier : ecrite dans la zone de la ligne
     * ([data-line-error], liee au champ par aria-describedby), champ marque
     * aria-invalid, focus rendu au champ de cette ligne. La ligne est retrouvee
     * par son RANG dans le conteneur ou le visiteur a agi (tiroir ou page).
     * Rend false si la ligne n'a pas de zone (repli : message global).
     */
    showLineError(line, message, itemEl) {
      if (!line || !message) return false;
      const dansTiroir = !!(itemEl && itemEl.closest('[data-mini-cart]'));
      const conteneur = dansTiroir
        ? document.querySelector('[data-mini-cart]')
        : document.querySelector('[data-cart-section]') || document.querySelector('[data-mini-cart]');
      const rang = parseInt(line, 10);
      const ligne = conteneur && conteneur.querySelector(`[data-cart-item][data-line="${rang}"]`);
      const zone = ligne && ligne.querySelector('[data-line-error]');
      if (!zone) return false;
      zone.textContent = message;
      zone.hidden = false;
      const champ = ligne.querySelector('[data-qty-input]');
      if (champ) {
        champ.setAttribute('aria-invalid', 'true');
        if (!champ.disabled) champ.focus();
      }
      this.announceError(message);
      return true;
    },

    /**
     * Erreur de l'ajout depuis un formulaire produit : sous le champ du
     * destinataire quand Shopify refuse son adresse (carte cadeau), sinon dans
     * la zone du formulaire, liee au champ de quantite, qui recoit le focus.
     */
    showFormError(form, data, message) {
      if (!form || !message) return false;
      const erreurs = data && data.errors && typeof data.errors === 'object' ? Object.keys(data.errors) : [];
      const destinataire = form.querySelector('[name="properties[Recipient email]"]');
      const zoneDestinataire = form.querySelector('[data-recipient-error]');
      if (destinataire && !destinataire.disabled && zoneDestinataire &&
          (erreurs.some((cle) => /email/i.test(cle)) || /e-?mail/i.test(message))) {
        zoneDestinataire.textContent = message;
        zoneDestinataire.hidden = false;
        destinataire.setAttribute('aria-invalid', 'true');
        destinataire.focus();
        this.announceError(message);
        return true;
      }
      const zone = form.querySelector('[data-form-error]');
      if (!zone) return false;
      zone.textContent = message;
      zone.hidden = false;
      if (form.id) {
        document.querySelectorAll(`[data-quantity-input][form="${form.id}"]`).forEach((champ) => champ.setAttribute('aria-invalid', 'true'));
      }
      zone.focus();
      this.announceError(message);
      return true;
    },

    clearFormError(form) {
      if (!form) return;
      form.querySelectorAll('[data-form-error], [data-recipient-error]').forEach((zone) => {
        zone.hidden = true;
        zone.textContent = '';
      });
      form.querySelectorAll('[aria-invalid="true"]').forEach((champ) => champ.removeAttribute('aria-invalid'));
      if (form.id) {
        document.querySelectorAll(`[data-quantity-input][form="${form.id}"]`).forEach((champ) => champ.removeAttribute('aria-invalid'));
      }
    },

    async addByVariantId(variantId, btn) {
      if (!variantId) return;
      btn?.classList.add('is-loading');
      const regler = StdEvents.lignes(btn || document, 'add', 'product', [{ merchandiseId: String(variantId), quantity: 1 }]);
      let regle = false;
      try {
        const response = await fetch(routes.cart_add_url || utils.cheminRacine('cart/add'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(Object.assign({ items: [{ id: Number(variantId), quantity: 1 }] }, this.sectionsRequest()))
        });
        const data = await utils.lireJsonPanier(response);
        if (!response.ok || !data) {
          const message = utils.messageErreurPanier(data, strings.cartAddError);
          Notify.show(message, 'error');
          StdEvents.erreur(btn, message);
          regler(null, message);
          regle = true;
          return;
        }
        await this.refresh({ sections: data.sections });
        StdEvents.panierActuel().then((json) => regler(json)).catch(() => regler(null));
        regle = true;
        // Le tiroir s'ouvre comme pour un ajout depuis la fiche produit : sans
        // cela, l'ajout rapide d'une carte remplissait le panier sans rien
        // montrer (le tiroir restait hors ecran, le focus sur le bouton).
        this.open(btn);
        Notify.show(strings.cartAdded);
      } catch (error) {
        console.error('Ajout upsell impossible:', error);
        Notify.show(strings.cartError, 'error');
        StdEvents.erreur(btn, strings.cartError);
      } finally {
        btn?.classList.remove('is-loading');
        if (!regle) regler(null, strings.cartError);
      }
    },

    async updateItem(itemEl, quantity) {
      const key = itemEl?.dataset.key;
      const line = itemEl?.dataset.line;
      if (!key && !line) return;
      // Une saisie faite PENDANT une autre mise a jour etait jetee sans un
      // mot : le panier restait a l'ancienne quantite, et aucun message de
      // stock ne sortait (mesure 1.9.2, page panier en francais). On garde la
      // derniere demande et on la rejoue a la fin de la mise a jour en cours.
      if (this.state.isUpdating) {
        this.pendingUpdate = { key, line, quantity };
        return;
      }

      this.state.isUpdating = true;
      // shopify:cart:lines-update (changement ou suppression), depuis la ligne.
      const regler = StdEvents.lignes(
        itemEl,
        quantity === 0 ? 'remove' : 'update',
        itemEl && itemEl.closest('[data-mini-cart]') ? 'dialog' : 'cart',
        [{ id: String(key || line), quantity: quantity }]
      );
      let regle = false;
      try {
        const body = key ? { id: key, quantity: quantity } : { line: parseInt(line, 10), quantity: quantity };
        const response = await fetch(routes.cart_change_url || utils.cheminRacine('cart/change'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(Object.assign(body, this.sectionsRequest()))
        });
        const data = await utils.lireJsonPanier(response);

        if (!response.ok || !data) {
          // Selon le point d'entree, Shopify met le detail dans
          // « description », dans « message », ou — pour /cart/change SANS
          // « .js » — dans « errors », qui peut etre une chaine ou un objet
          // { champ: [messages] }. Mesure : « Only 3 items were added to your
          // cart due to availability. » n'arrivait que par « errors », et le
          // client lisait le message generique du theme.
          // La ligne affichait encore la quantite refusee (9 saisi, 3 au
          // panier) : on re-rend le panier pour revenir a l'etat reel.
          const rafraichi = await this.refresh();
          if (!rafraichi) this.revertQuantity(itemEl);
          // REFUS POUR STOCK : le message du theme, avec le nombre disponible.
          // Celui de Shopify ne le dit pas de la meme facon selon la langue
          // (« 3 articles seulement ont ete ajoutes … en raison de la
          // disponibilite ») et la page panier en francais ne le faisait pas
          // lire comme un message de stock (mesure 1.9.2). La quantite relue
          // dans la ligne re-rendue est celle que le panier a gardee. La ligne
          // se retrouve par son RANG : sa cle change quand Shopify recalcule
          // le panier (remise appliquee), et la recherche par cle ne trouvait
          // plus rien.
          const champ = rafraichi && line
            ? document.querySelector(`[data-cart-item][data-line="${parseInt(line, 10)}"] [data-qty-input]`)
            : null;
          const garde = champ ? parseInt(champ.value, 10) : NaN;
          const message = response.status === 422 && quantity > 0 && garde > 0 && garde < quantity && strings.cartQuantityLimited
            ? utils.pluralString(strings.cartQuantityLimited, garde).replace('[quantity]', String(garde))
            : utils.messageErreurPanier(data);
          // L'erreur va dans la ligne, sous son champ, et le focus reste sur le
          // champ de la ligne ; le message global ne sert qu'en repli.
          if (!this.showLineError(line, message, itemEl)) Notify.show(message, 'error');
          StdEvents.erreur(itemEl, message);
          regler(null, message);
          regle = true;
          return;
        }
        await this.refresh({ sections: data.sections, cart: data });
        regler(data);
        regle = true;
        // QUANTITE PLAFONNEE PAR LE STOCK, SANS ERREUR. Quand la variante suit
        // son stock, Shopify peut repondre 200 en ramenant la ligne au stock
        // disponible (5 demandes, 3 au panier) : le champ se remettait a 3 sans
        // un mot (mesure 1.9.2, page panier). On le dit, dans la region annoncee.
        const lignes = Array.isArray(data.items) ? data.items : [];
        const ligne = (line && lignes[parseInt(line, 10) - 1]) || (key ? lignes.find((item) => item.key === key) : null);
        if (quantity > 0 && ligne && ligne.quantity < quantity && strings.cartQuantityLimited) {
          const message = utils.pluralString(strings.cartQuantityLimited, ligne.quantity).replace('[quantity]', String(ligne.quantity));
          if (!this.showLineError(line, message, itemEl)) Notify.show(message, 'error');
        }
      } catch (error) {
        console.error('Could not update the cart:', error);
        Notify.show(strings.cartError, 'error');
        StdEvents.erreur(itemEl, strings.cartError);
        // RETOUR EN ARRIERE DE L'AFFICHAGE OPTIMISTE.
        // La branche « !response.ok » ci-dessus re-rend bien le panier ; ce
        // catch-ci, lui, ne le faisait pas. Mesure 1.7.2, requetes du panier
        // coupees au navigateur : apres un « +1 » dans le tiroir, le message
        // etait bien annonce mais le champ de quantite restait a 3 alors que
        // cart.js et le sous-total restaient a 2 (« Subtotal €236,00 EUR ») —
        // le client lisait une quantite que son panier n'avait pas
        // (liquid-theme-standards, Optimistic UI : « revert on failure »).
        //
        // Le repli etait place dans un catch autour de refresh(), qui ne LEVE
        // pas : il avale son echec et rend simplement false. Le repli ne
        // s'executait donc jamais, et l'alerte etait encore mesuree en 1.8.1
        // (champ a 3, panier a 2). On lit maintenant ce que refresh() repond.
        if (!(await this.refresh())) this.revertQuantity(itemEl);
      } finally {
        if (!regle) regler(null, strings.cartError);
        this.state.isUpdating = false;
        const suivante = this.pendingUpdate;
        this.pendingUpdate = null;
        if (suivante) {
          // Par le rang d'abord : la cle d'une ligne change avec le panier.
          const ligne = (suivante.line && document.querySelector(`[data-cart-item][data-line="${parseInt(suivante.line, 10)}"]`))
            || (suivante.key ? document.querySelector(`[data-cart-item][data-key="${CSS.escape(suivante.key)}"]`) : null);
          if (ligne) this.updateItem(ligne, suivante.quantity);
        }
      }
    }
  };

  // ============================================
  // QUICK VIEW
  // ============================================
  const QuickView = {
    lastFocus: null,

    init() {
      this.modal = document.getElementById('QuickView');
      if (!this.modal) return;
      if (this.bound) return;
      this.bindEvents();
      this.bound = true;
    },

    bindEvents() {
      document.addEventListener('click', (e) => {
        const trigger = e.target.closest('[data-quick-view-trigger]');
        if (trigger) {
          e.preventDefault();
          if (trigger.dataset.productHandle) this.open(trigger.dataset.productHandle, trigger);
          return;
        }
        if (!this.modal) return;
        if (e.target.closest('[data-quick-view-close]')) this.close();
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        // Echap deja consomme par un calque du dessus (tiroir panier) : sans
        // ce test, ce calque devenait « du dessus » des la fermeture du
        // premier et se fermait sur le MEME Echap (mesure 1.9.2).
        if (e.defaultPrevented) return;
        if (!this.modal.classList.contains('is-active')) return;
        if (!utils.echapPourMoi(this.modal)) return;
        e.preventDefault();
        this.close();
      });

      this.modal.addEventListener('click', (e) => {
        // Vignettes de l'apercu : la grande image prend celle choisie.
        const vignette = e.target.closest('[data-qv-thumb]');
        if (vignette) {
          const galerie = vignette.closest('.quick-view__gallery');
          const image = galerie && galerie.querySelector('.quick-view__image');
          if (image) {
            if (vignette.dataset.srcset) image.srcset = vignette.dataset.srcset;
            image.src = vignette.dataset.src;
            image.alt = vignette.dataset.alt || '';
          }
          galerie?.querySelectorAll('[data-qv-thumb]').forEach((b) => b.setAttribute('aria-pressed', b === vignette ? 'true' : 'false'));
          return;
        }
        const qtyBtn = e.target.closest('[data-product-qty]');
        if (!qtyBtn) return;
        const input = qtyBtn.closest('.product-quantity')?.querySelector('[data-quantity-input]');
        if (input) utils.stepQuantity(input, parseInt(qtyBtn.dataset.productQty, 10));
      });
    },

    /**
     * Le contenu est rendu par le serveur : sections/quick-view-product.liquid
     * demandee a l'API de rendu de section sur l'adresse du produit. Prix,
     * variantes (option_values au changement, voir VariantSwap), regles de
     * quantite, abonnements et formulaire d'ajout sont ceux de la fiche.
     */
    async open(handle, trigger) {
      const body = this.modal.querySelector('[data-quick-view-body]');
      try {
        const url = new URL(utils.localizedPath(`/products/${handle}`), window.location.origin);
        url.searchParams.set('section_id', 'quick-view-product');
        const response = await fetch(url.toString());
        if (!response.ok) throw new Error(response.status);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const root = doc.querySelector('[data-product-root]');
        if (!root || !body) throw new Error('quick-view-product');
        body.replaceChildren(root);

        const title = body.querySelector('#QuickViewTitle');
        if (title) this.modal.setAttribute('aria-labelledby', 'QuickViewTitle');

        const active = document.activeElement;
        this.lastFocus = active && active !== document.body ? active : trigger || null;
        this.modal.classList.add('is-active');
        this.modal.setAttribute('aria-hidden', 'false');
        utils.lockScroll(true);
        utils.trapFocus(this.modal, this.modal.querySelector('button[data-quick-view-close]'));
        HistoryOverlay.ouvert('apercu', () => this.close());
        // shopify:product:view, contexte dialog : une fois par ouverture.
        const vue = body.querySelector('lumiere-view-event');
        if (vue) StdEvents.charger().then((m) => { if (m && typeof vue.dispatchViewEvent === 'function') vue.dispatchViewEvent(); }).catch(() => {});
      } catch (error) {
        console.error('Quick view unavailable:', error);
        // Repli : on laisse le client aller sur la fiche produit.
        window.location.href = utils.localizedPath(`/products/${handle}`);
      }
    },

    /**
     * Ouvre le panneau vide, pour l'editeur de theme uniquement : il n'y a pas
     * de produit a charger quand le marchand selectionne la section.
     */
    openEmpty() {
      if (!this.modal) this.modal = document.querySelector('[data-quick-view]');
      if (!this.modal) return;
      this.modal.classList.add('is-active');
      this.modal.setAttribute('aria-hidden', 'false');
    },

    close() {
      if (!this.modal) return;
      HistoryOverlay.ferme('apercu');
      this.modal.classList.remove('is-active');
      this.modal.setAttribute('aria-hidden', 'true');
      utils.lockScroll(false);
      utils.releaseFocus(this.modal);
      utils.focusBack(this.lastFocus, '[data-quick-view-trigger]');
    }
  };

  // ============================================
  // SHOPIFY MARKETS
  // ============================================
  const Markets = {
    init() {
      if (!this.bound) {
        this.bindEvents();
        this.bound = true;
      }
      this.suggestMarket();
    },

    bindEvents() {
      document.addEventListener('click', (e) => {
        const toggle = e.target.closest('.markets-selectors__toggle');
        if (toggle) {
          e.stopPropagation();
          const group = toggle.closest('[data-market-dropdown]');
          const isOpen = group.classList.contains('is-open');
          this.closeAll();
          if (!isOpen) {
            group.classList.add('is-open');
            toggle.setAttribute('aria-expanded', 'true');
            // Declencheur memorise : Echap doit rendre le focus ici, sinon le
            // focus restait dans un panneau devenu invisible.
            this.lastFocus = toggle;
          }
          return;
        }

        const country = e.target.closest('[data-country-code]');
        if (country) {
          this.submit('country_code', country.dataset.countryCode);
          return;
        }

        const language = e.target.closest('[data-language-code]');
        if (language) {
          e.preventDefault();
          this.submit('language_code', language.dataset.languageCode);
          return;
        }

        if (e.target.closest('[data-market-banner-close]')) {
          document.getElementById('MarketBanner')?.classList.remove('is-visible');
          this.reserverPlace(null);
          try {
            sessionStorage.setItem('lumiere_market_banner_dismissed', '1');
          } catch (err) {
            /* mode prive */
          }
          return;
        }

        const switchBtn = e.target.closest('[data-market-banner-switch]');
        if (switchBtn && switchBtn.dataset.detectedCountry) {
          this.submit('country_code', switchBtn.dataset.detectedCountry);
          return;
        }

        this.closeAll();
      });

      // UN SEUL ECHAP = UNE SEULE FERMETURE.
      // Mesure 1.7.2 : deux ecouteurs independants sur « document », celui-ci
      // et celui du Header (qui ferme le menu mobile), sans stopPropagation ni
      // garde « un panneau est ouvert ». Un seul Echap fermait donc le panneau
      // de marche ET le menu mobile (#MobileMenu aria-hidden repassait a true),
      // et le focus partait sur button.header__menu-toggle au lieu de revenir
      // au bouton du panneau. Mesure a 390 et a 320.
      // La phase de CAPTURE, et non la bulle : on passe ainsi avant l'ecouteur
      // du Header, pose sur le meme document, quel que soit l'ordre
      // d'enregistrement des deux modules. stopPropagation suffit alors a
      // empecher l'ecouteur de bulle de se jouer.
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape' && e.key !== 'Esc') return;
          if (this.closeAll()) {
            e.stopPropagation();
            e.preventDefault();
          }
        },
        true
      );

      // Le panneau se ferme aussi quand le focus en sort (Tab depuis le dernier
      // choix, ou clic ailleurs) : sinon un menu ouvert reste derriere le focus,
      // et le lecteur d'ecran annonce des choix que personne ne voit (WCAG 1.4.13).
      document.addEventListener('focusout', (e) => {
        const group = e.target.closest('[data-market-dropdown]');
        if (!group || !group.classList.contains('is-open')) return;
        if (group.contains(e.relatedTarget)) return;
        group.classList.remove('is-open');
        group.querySelector('.markets-selectors__toggle')?.setAttribute('aria-expanded', 'false');
        this.lastFocus = null;
      });
    },

    /**
     * Ferme tous les panneaux de marche.
     * @returns {boolean} vrai si au moins un panneau etait ouvert — l'appelant
     *   s'en sert pour ne pas enchainer une seconde fermeture (voir l'ecouteur
     *   d'Echap).
     */
    closeAll() {
      // Le focus ne revient au declencheur que s'il etait DANS le panneau qu'on
      // ferme : sinon un clic ailleurs sur la page volerait le focus.
      let focusWasInside = false;
      let closed = false;
      document.querySelectorAll('[data-market-dropdown]').forEach((group) => {
        if (group.classList.contains('is-open')) {
          closed = true;
          if (group.contains(document.activeElement)) focusWasInside = true;
          // Le focus peut aussi se tenir SUR le declencheur du panneau, et non
          // dedans : c'est le cas mesure en 1.7.2 dans le menu mobile, ou l'on
          // ouvre le panneau a Entree depuis son bouton. Ni focusWasInside ni
          // « plus rien de focalise » n'etaient alors vrais, donc le focus
          // n'etait pas rendu (focusSurBouton: false a 390 et a 320).
          if (group.querySelector('.markets-selectors__toggle') === document.activeElement) {
            focusWasInside = true;
          }
        }
        group.classList.remove('is-open');
        group.querySelector('.markets-selectors__toggle')?.setAttribute('aria-expanded', 'false');
      });
      // Le focus revient aussi quand PERSONNE ne le tient (document.activeElement
      // vaut <body>) : dans le menu mobile, Echap fermait les trois panneaux sans
      // rendre le focus au declencheur (mesure 1.6.1 a 390, 360 et 320, alors que
      // les panneaux de l'en-tete le rendaient bien a 1440). On ne le vole jamais
      // a un vrai element : seul le cas « plus rien de focalise » est ajoute.
      const personne = document.activeElement === document.body || !document.activeElement;
      if (focusWasInside || personne) {
        utils.focusBack(this.lastFocus, '.markets-selectors__toggle');
      }
      this.lastFocus = null;
      return closed;
    },

    submit(field, value) {
      const form = document.getElementById('MarketForm');
      if (!form) return;
      const input = form.querySelector(`[data-market-${field.replace('_code', '')}]`);
      if (!input) return;
      input.value = value;
      form.submit();
    },

    /**
     * Suggestion de marche via l'endpoint Shopify, pas de service tiers :
     * aucune IP n'est envoyee en dehors de la boutique.
     */
    /**
     * Nom du pays DANS la locale affichee.
     * L'endpoint Shopify renvoie le nom dans la langue par defaut de la
     * boutique (« Suisse » sur une page anglaise) : on prefere donc les noms
     * rendus par Liquid dans la locale courante, puis Intl.DisplayNames, et en
     * dernier recours seulement le nom renvoye par l'endpoint.
     * @param {string} isoCode - code pays ISO 3166-1 alpha-2
     * @param {string} fallback - nom renvoye par l'endpoint
     * @returns {string}
     */
    localizedCountryName(isoCode, fallback) {
      const code = (isoCode || '').toUpperCase();
      if (!code) return fallback;

      const node = document.querySelector('[data-market-country-names]');
      if (node) {
        try {
          const names = JSON.parse(node.textContent);
          if (names[code]) return names[code];
        } catch (e) {
          /* JSON illisible : on continue avec les replis */
        }
      }

      try {
        const locale = themeData.locale || document.documentElement.lang;
        const display = new Intl.DisplayNames([locale], { type: 'region' });
        const name = display.of(code);
        if (name && name !== code) return name;
      } catch (e) {
        /* Intl.DisplayNames indisponible */
      }

      return fallback;
    },

    /**
     * Reserve la place du bandeau de marche.
     *
     * Le bandeau est hors du flux (sinon son apparition decalait toute la page
     * de 77 px : CLS 0,125 a 360 px). Hors du flux, il RECOUVRAIT les 54 a
     * 75 derniers pixels du document — mesure : la ligne de copyright finissait
     * 42,6 px sous lui. On rend donc sa hauteur au document par le bas, et on
     * la retire a la fermeture. Pose APRES la premiere peinture et tout en bas
     * du document, ce remplissage ne decale rien au-dessus : le CLS reste
     * inchange.
     */
    reserverPlace(banner) {
      const racine = document.documentElement;
      if (!banner) {
        document.body.style.paddingBottom = '';
        racine.style.scrollPaddingBottom = '';
        return;
      }
      const poser = () => {
        const h = banner.offsetHeight;
        if (!h) return;
        // Le remplissage du BAS DU DOCUMENT vaut exactement la hauteur du
        // bandeau : le pied finit alors pile au-dessus de lui, sans trou.
        document.body.style.paddingBottom = `${h}px`;
        // Le remplissage du DEFILEMENT, lui, prend une marge. Mesure 1.7.3 sur
        // le theme d'essai (390x480, collections/all) : a l'exact, le
        // defilement que le navigateur fait lui-meme pour amener l'element
        // focalise dans la fenetre le posait PILE sur le bord du bandeau, et
        // l'arrondi laissait 3 a 5 px de recouvrement sur les boutons de
        // favoris des cartes. Avec la marge : 0 arret couvert.
        racine.style.scrollPaddingBottom = `${h + MARGE_FOCUS_PX}px`;
      };
      poser();
      if (!this.hauteurSuivie && 'ResizeObserver' in window) {
        this.hauteurSuivie = true;
        new ResizeObserver(() => {
          if (banner.classList.contains('is-visible')) poser();
        }).observe(banner);
      }
      this.gardeFocus(banner);
    },

    /**
     * Degage du dessous du bandeau l'element qui vient de prendre le focus.
     *
     * La place rendue au document par le bas (reserverPlace) et le
     * scroll-padding-bottom suffisent quand le navigateur DOIT defiler pour
     * amener l'element dans la fenetre. Ils ne suffisent pas quand l'element est
     * deja visible mais sous le bandeau : aucun defilement n'a lieu, donc aucun
     * rembourrage ne s'applique. Mesure 1.7.2, point focus-sous-en-tete : le
     * bandeau recouvrait encore 2 a 14 arrets de tabulation aux petites hauteurs
     * (fenetre de 480 px, zoom 400 %), ou il prend plusieurs lignes et une large
     * part de la fenetre. WCAG 2.4.11 (Focus Not Obscured).
     *
     * On mesure donc le recouvrement reel a chaque prise de focus et on defile
     * juste assez. La souris n'est pas concernee : le defilement ne part que
     * pour un focus VISIBLE au clavier (:focus-visible), sinon un clic sur un
     * bouton bas de page ferait sauter la page sous le doigt.
     */
    gardeFocus(banner) {
      if (this.focusGarde) return;
      this.focusGarde = true;
      document.addEventListener('focusin', (e) => {
        const cible = e.target;
        if (!banner.classList.contains('is-visible')) return;
        if (!cible || !cible.getBoundingClientRect || banner.contains(cible)) return;
        try {
          if (!cible.matches(':focus-visible')) return;
        } catch (err) {
          // :focus-visible non reconnu : on continue, le defilement reste juste.
        }
        // Deux images avant de mesurer : le navigateur fait SON defilement
        // d'amenee a la fenetre apres l'evenement focusin, et une mesure prise
        // tout de suite etait defaite juste apres (mesure 1.7.3 : la page
        // defilait bien de 20 px, puis le navigateur la ramenait).
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (document.activeElement !== cible) return;
          const haut = banner.getBoundingClientRect().top;
          const boite = cible.getBoundingClientRect();
          const cache = boite.bottom - haut;
          if (cache <= 0) return;
          window.scrollBy({ top: cache + MARGE_FOCUS_PX, left: 0, behavior: 'auto' });
        }));
      });
    },

    async suggestMarket() {
      const banner = document.getElementById('MarketBanner');
      if (!banner) return;
      try {
        if (sessionStorage.getItem('lumiere_market_banner_dismissed')) return;
      } catch (e) {
        /* mode prive */
      }

      try {
        /*
         * L'endpoint renvoie le nom du pays dans la langue de l'URL appelee.
         * Appele sur window.shopUrl (racine sans prefixe de locale), il repond
         * toujours dans la langue par defaut de la boutique : d'ou « Suisse »
         * sur la page anglaise. On passe donc par routes.root_url, qui porte
         * le prefixe de la locale affichee (/en, /fr...).
         */
        const root = routes.root_url || '/';
        const endpoint = `${root.replace(/\/$/, '')}/browsing_context_suggestions.json`;
        const res = await fetch(endpoint);
        if (!res.ok) return;
        const data = await res.json();
        const suggested = data.detected_values && data.detected_values.country;
        if (!suggested || !suggested.handle) return;

        const detected = String(suggested.handle).toUpperCase();
        const current = document.querySelector('[data-country-code][aria-current="true"]');
        if (current && (current.dataset.countryCode || '').toUpperCase() === detected) return;

        const text = banner.querySelector('[data-market-banner-text]');
        const switchBtn = banner.querySelector('[data-market-banner-switch]');
        if (!text || !switchBtn) return;

        const countryName = this.localizedCountryName(detected, suggested.name);
        text.textContent = utils.interpolate(strings.marketBanner, 'country', countryName);
        switchBtn.dataset.detectedCountry = detected;
        banner.classList.add('is-visible');
        this.reserverPlace(banner);
      } catch (e) {
        /* suggestion indisponible : on n'affiche rien */
      }
    }
  };

  // ============================================
  // VARIANTES PRODUIT
  // ============================================
  const ProductVariants = {
    init(scope) {
      const section = (scope || document).querySelector('[data-section-type="product"]');
      if (!section) return;
      if (section.dataset.variantsBound === 'true') return;
      section.dataset.variantsBound = 'true';
      this.section = section;
      this.bindEvents();
    },

    bindEvents() {
      const section = this.section;

      section.addEventListener('click', (e) => {
        const qtyBtn = e.target.closest('[data-product-qty]');
        if (qtyBtn) {
          const input = qtyBtn.closest('.product-quantity')?.querySelector('[data-quantity-input]');
          if (input) utils.stepQuantity(input, parseInt(qtyBtn.dataset.productQty, 10));
          return;
        }

        const thumb = e.target.closest('.product-gallery__thumb');
        if (thumb) {
          this.goToSlide(Array.from(section.querySelectorAll('.product-gallery__thumb')).indexOf(thumb));
          return;
        }

        const prev = e.target.closest('.product-gallery__nav-btn--prev');
        const next = e.target.closest('.product-gallery__nav-btn--next');
        if (prev || next) {
          const slides = section.querySelectorAll('.product-gallery__slide');
          const current = Array.from(slides).findIndex((s) => s.classList.contains('is-active'));
          const target = prev
            ? (current - 1 + slides.length) % slides.length
            : (current + 1) % slides.length;
          this.goToSlide(target);
        }
      });

      // Les vignettes sont une liste d'onglets (role="tablist") : les fleches
      // gauche et droite deplacent la selection, Debut et Fin vont aux bouts, et
      // le focus suit la selection. Un seul arret de tabulation pour toute la
      // galerie, c'est ce que demande le patron APG Tabs.
      section.addEventListener('keydown', (e) => {
        const thumb = e.target.closest('.product-gallery__thumb');
        if (!thumb) return;
        const thumbs = Array.from(section.querySelectorAll('.product-gallery__thumb'));
        const ici = thumbs.indexOf(thumb);
        let cible = -1;
        if (e.key === 'ArrowLeft') cible = (ici - 1 + thumbs.length) % thumbs.length;
        else if (e.key === 'ArrowRight') cible = (ici + 1) % thumbs.length;
        else if (e.key === 'Home') cible = 0;
        else if (e.key === 'End') cible = thumbs.length - 1;
        if (cible < 0) return;
        e.preventDefault();
        this.goToSlide(cible);
        thumbs[cible].focus();
      });
    },

    goToSlide(index) {
      if (index < 0) return;
      const slides = this.section.querySelectorAll('.product-gallery__slide');
      const thumbs = this.section.querySelectorAll('.product-gallery__thumb');
      slides.forEach((slide, i) => {
        const active = i === index;
        slide.classList.toggle('is-active', active);
        slide.setAttribute('aria-hidden', active ? 'false' : 'true');
        // Panneau d'onglet : seul le panneau visible recoit le focus (Tab sort
        // de l'onglet vers son panneau).
        if (slide.getAttribute('role') === 'tabpanel') slide.setAttribute('tabindex', active ? '0' : '-1');
        // Affiche de la video posee quand sa diapositive s'affiche : rien n'est
        // telecharge pour une diapositive cachee.
        if (active) {
          slide.querySelectorAll('video[data-poster]').forEach((video) => {
            video.setAttribute('poster', video.dataset.poster);
            video.removeAttribute('data-poster');
          });
        }
      });
      thumbs.forEach((thumb, i) => {
        const actif = i === index;
        thumb.classList.toggle('is-active', actif);
        thumb.setAttribute('aria-selected', actif ? 'true' : 'false');
        // tabindex ITINERANT : seule la vignette selectionnee est dans l'ordre
        // de tabulation, les fleches font le reste (APG Tabs).
        thumb.setAttribute('tabindex', actif ? '0' : '-1');
      });
    }
  };

  // ============================================
  // CHANGEMENT DE VARIANTE (fiche et apercu rapide)
  // ============================================
  /**
   * La variante se resout COTE SERVEUR. Au changement d'une option, on
   * redemande la section a l'API de rendu de section avec les valeurs
   * d'option choisies (option_values = identifiants des valeurs) ; Shopify
   * rend la variante qui leur correspond, sa disponibilite par valeur
   * (product_option_value.available), son prix, son prix unitaire, ses regles
   * de quantite et le retrait en magasin. Les parties marquees
   * data-variant-swap sont remplacees par celles du serveur, puis le focus
   * revient au champ que le visiteur vient de changer.
   *
   * Conteneur : [data-product-root] avec data-section-id et data-product-url.
   */
  const VariantSwap = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('change', (e) => {
        const input = e.target.closest('[data-option-value]');
        if (!input) return;
        const root = input.closest('[data-product-root]');
        if (root) this.update(root, input);
      });
    },

    /** Options choisies, au format { name, value } des evenements standard. */
    selectedOptions(root) {
      const choix = [];
      root.querySelectorAll('[data-option-value][data-option-name]').forEach((el) => {
        if (el.tagName === 'SELECT') choix.push({ name: el.dataset.optionName, value: el.value });
        else if (el.checked) choix.push({ name: el.dataset.optionName, value: el.value });
      });
      return choix;
    },

    selectedValueIds(root) {
      const ids = [];
      root.querySelectorAll('[data-option-value]').forEach((el) => {
        if (el.tagName === 'SELECT') {
          const opt = el.selectedOptions[0];
          if (opt && opt.dataset.optionValueId) ids.push(opt.dataset.optionValueId);
        } else if (el.checked && el.dataset.optionValueId) {
          ids.push(el.dataset.optionValueId);
        }
      });
      return ids;
    },

    async update(root, input) {
      const sectionId = root.dataset.sectionId;
      const productUrl = root.dataset.productUrl;
      if (!sectionId || !productUrl) return;

      this.controller?.abort();
      this.controller = new AbortController();
      const url = new URL(productUrl, window.location.origin);
      url.searchParams.set('option_values', this.selectedValueIds(root).join(','));
      url.searchParams.set('section_id', sectionId);

      // shopify:product:select, depuis l'element produit, a chaque changement
      // d'option ; la promesse rend la variante trouvee (ou null) et n'est
      // jamais rejetee (un rejet sans ecouteur serait une erreur de console).
      const options = this.selectedOptions(root);
      let reglerChoix = () => {};
      const promesseChoix = new Promise((resolve) => {
        reglerChoix = resolve;
      });
      if (root.dataset.productId && options.length) {
        StdEvents.emettre(root, (m) => new m.ProductSelectEvent({
          product: { id: root.dataset.productId, title: root.dataset.productTitle || '', handle: root.dataset.productHandle || '' },
          selectedOptions: options,
          promise: promesseChoix
        }));
      }

      let doc;
      try {
        const response = await fetch(url.toString(), { signal: this.controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      } catch (error) {
        reglerChoix({ variant: null });
        if (error.name === 'AbortError') return;
        Notify.show(strings.variantError, 'error');
        return;
      }

      const fresh = doc.querySelector('[data-product-root]');
      if (!fresh) {
        reglerChoix({ variant: null });
        return;
      }
      const varianteServie = fresh.querySelector('[data-product-variant-id]');
      if (varianteServie && varianteServie.value) {
        reglerChoix({
          variant: {
            id: varianteServie.value,
            title: varianteServie.dataset.variantTitle || '',
            availableForSale: varianteServie.dataset.variantAvailable === 'true',
            price: { amount: String(varianteServie.dataset.variantPrice || '0'), currencyCode: themeData.currency || '' },
            selectedOptions: this.selectedOptions(fresh)
          }
        });
      } else {
        reglerChoix({ variant: null });
      }
      const focusId = input.id;
      const boutonAvant = root.querySelector('[data-variant-swap="add-button"]')?.textContent.trim() || '';

      fresh.querySelectorAll('[data-variant-swap]').forEach((el) => {
        const key = el.dataset.variantSwap;
        const current = root.querySelector(`[data-variant-swap="${key}"]`);
        if (!current) return;
        // Une region live REMPLACEE n'est pas annoncee (le lecteur d'ecran
        // observe l'ancien noeud) : le prix garde son element, seul son
        // contenu change, et le nouveau prix est lu.
        if (current.hasAttribute('aria-live')) current.innerHTML = el.innerHTML;
        else current.replaceWith(el);
      });

      // Disponibilite : le nouvel etat du bouton (epuise, ajouter) est
      // annonce quand il change, sans deplacer le focus.
      const boutonApres = root.querySelector('[data-variant-swap="add-button"]')?.textContent.trim() || '';
      const statut = root.querySelector('[data-variant-status]');
      if (statut && boutonApres && boutonApres !== boutonAvant) {
        statut.textContent = '';
        window.requestAnimationFrame(() => {
          statut.textContent = boutonApres;
        });
      }

      // Champ cache de la variante : la valeur change, l'element reste (la
      // banniere de paiement en plusieurs fois ecoute son evenement change).
      const freshId = fresh.querySelector('[data-product-variant-id]');
      const idInput = root.querySelector('[data-product-variant-id]');
      if (freshId && idInput && idInput.value !== freshId.value) {
        idInput.value = freshId.value;
        idInput.dataset.featuredMediaId = freshId.dataset.featuredMediaId || '';
        idInput.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // Image de la variante : la galerie de la fiche montre le media que le
      // marchand a associe a la variante choisie.
      const mediaId = freshId && freshId.dataset.featuredMediaId;
      const fiche = root.closest('[data-section-type="product"]');
      if (mediaId && fiche && ProductVariants.section === fiche) {
        const slides = Array.from(fiche.querySelectorAll('.product-gallery__slide'));
        const rang = slides.findIndex((slide) => slide.dataset.mediaId === mediaId);
        if (rang >= 0 && !slides[rang].classList.contains('is-active')) ProductVariants.goToSlide(rang);
      }

      // Regles de quantite de la nouvelle variante.
      const rules = root.querySelector('[data-variant-swap="qty-rules"]');
      const qty = root.querySelector('[data-quantity-input]');
      if (rules && qty) {
        qty.min = rules.dataset.min || '1';
        qty.step = rules.dataset.step || '1';
        if (rules.dataset.max) qty.max = rules.dataset.max;
        else qty.removeAttribute('max');
        utils.stepQuantity(qty, 0);
      }

      if (root.dataset.updateUrl === 'true' && freshId) {
        const pageUrl = new URL(window.location.href);
        pageUrl.searchParams.set('variant', freshId.value);
        window.history.replaceState({}, '', pageUrl.toString());
      }

      if (focusId) document.getElementById(focusId)?.focus();
    }
  };

  // ============================================
  // RETRAIT EN MAGASIN
  // ============================================
  /**
   * Rafraichit le bloc de retrait quand la variante change.
   *
   * La disponibilite par point de retrait depend de la variante : elle est
   * rendue cote serveur pour la variante affichee, puis re-rendue par l'API de
   * rendu de section (/variants/<id>/?section_id=pickup-availability), comme
   * le fait Shopify. Sans JavaScript, la page affiche la disponibilite de la
   * variante chargee, ce qui reste juste.
   */
  const Pickup = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-pickup-toggle]');
        if (!toggle) return;
        const liste = document.getElementById(toggle.getAttribute('aria-controls'));
        if (!liste) return;
        const ouvert = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', ouvert ? 'false' : 'true');
        liste.hidden = ouvert;
      });
    },
  };

  // ============================================
  // PREFERENCES DE COOKIES (banniere de Shopify)
  // ============================================
  /**
   * Le bouton du pied de page rouvre la banniere de consentement de Shopify ;
   * il n'apparait que si elle est chargee sur la boutique.
   */
  const CookiePreferences = {
    ouvrir() {
      if (window.privacyBanner && typeof window.privacyBanner.showPreferences === 'function') {
        window.privacyBanner.showPreferences();
        return true;
      }
      return false;
    },
    /** Montre le bouton quand la banniere de Shopify est chargee (lu a chaque appel). */
    reveler() {
      const dispo = !!(window.privacyBanner && typeof window.privacyBanner.showPreferences === 'function');
      document.querySelectorAll('[data-cookie-preferences-item]').forEach((item) => {
        item.hidden = !dispo;
      });
    },
    init() {
      this.reveler();
      // Ecouteurs poses une seule fois : init() repasse a chaque rendu de
      // section (editeur, API de rendu) ; un « load » par rendu s'empilait
      // (mesure 1.9.11-b0b43ea, ecouteurs empiles).
      if (this.bound) return;
      this.bound = true;
      window.addEventListener('load', () => this.reveler(), { once: true });
      document.addEventListener('click', (e) => {
        if (e.target.closest('[data-cookie-preferences]')) this.ouvrir();
      });
    }
  };

  // ============================================
  // PAYS D'UNE ADRESSE : LA SAISIE REAFFICHEE
  // ============================================
  /**
   * Apres une erreur, Shopify renvoie la page avec la saisie dans form.country
   * (data-default) : la liste des pays la reselectionne, au lieu de revenir
   * au premier pays.
   */
  const AddressCountry = {
    init(scope) {
      (scope || document).querySelectorAll('[data-address-country][data-default]').forEach((select) => {
        const voulu = select.dataset.default;
        if (!voulu) return;
        const option = Array.from(select.options).find((o) => o.value === voulu || o.text === voulu);
        if (option) select.value = option.value;
      });
    }
  };

  // ============================================
  // DEFILEMENT CONTINU (bandeau de logos) : BOUTON PAUSE
  // ============================================
  /**
   * Un defilement infini doit pouvoir etre arrete par une commande (WCAG
   * 2.2.2) : le bouton pose la classe is-paused sur le bandeau qu'il commande
   * et dit l'action suivante (Pause / Lecture).
   */
  const Marquee = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-marquee-toggle]');
        if (!btn) return;
        const marquee = document.getElementById(btn.getAttribute('aria-controls'));
        if (!marquee) return;
        const paused = marquee.classList.toggle('is-paused');
        btn.textContent = paused ? btn.dataset.labelPlay : btn.dataset.labelPause;
      });
    }
  };

  // ============================================
  // RANGEES A GLISSER : BOUTONS PRECEDENT / SUIVANT
  // ============================================
  /**
   * Une rangee qui defile au glisser recoit deux boutons (commande a un seul
   * pointeur) : [data-scroll-target] nomme l'id de la rangee, data-scroll-dir
   * le sens. Le pas est la largeur d'un element ; le defilement doux suit la
   * preference de mouvement reduit.
   */
  const ScrollButtons = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-scroll-target]');
        if (!btn) return;
        const list = document.getElementById(btn.dataset.scrollTarget);
        if (!list) return;
        const item = list.firstElementChild;
        const pas = item ? item.getBoundingClientRect().width : list.clientWidth;
        const reduit = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        list.scrollBy({ left: Number(btn.dataset.scrollDir || 1) * pas, behavior: reduit ? 'auto' : 'smooth' });
      });
    }
  };

  // ============================================
  // LECTEURS TIERS (YouTube, Vimeo) AU CLIC
  // ============================================
  /**
   * Le lecteur d'un tiers ne se pose qu'apres le clic du visiteur sur
   * l'apercu, ou, pour un lecteur marque data-embed-auto, des que le
   * consentement marketing est donne (API Customer Privacy de Shopify).
   */
  const ThirdPartyEmbed = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-embed-load]');
        if (!btn) return;
        const box = btn.closest('[data-third-party-embed]');
        if (box) this.load(box, true);
      });
      // Consentement donne pendant la visite : les lecteurs automatiques
      // se posent a ce moment-la.
      document.addEventListener('visitorConsentCollected', (e) => {
        if (e.detail && e.detail.marketingAllowed) this.loadAuto();
        // Retrait du consentement : les lecteurs poses automatiquement sont
        // retires (l'apercu revient), plus aucune requete vers le tiers.
        else if (e.detail && e.detail.marketingAllowed === false) this.unloadAuto();
      });
      if (this.marketingAllowed()) this.loadAuto();
    },

    marketingAllowed() {
      const privacy = window.Shopify && window.Shopify.customerPrivacy;
      try {
        return !!(privacy && typeof privacy.marketingAllowed === 'function' && privacy.marketingAllowed());
      } catch (err) {
        return false;
      }
    },

    loadAuto() {
      // Mouvement reduit : aucune lecture ne demarre seule.
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      document.querySelectorAll('[data-third-party-embed][data-embed-auto]').forEach((box) => this.load(box, false));
    },

    unloadAuto() {
      document.querySelectorAll('[data-third-party-embed][data-embed-auto][data-embed-loaded="true"]').forEach((box) => {
        const apercu = this.apercus && this.apercus.get(box);
        if (!apercu) return;
        box.replaceChildren(...apercu);
        box.dataset.embedLoaded = 'false';
      });
    },

    load(box, focus) {
      if (box.dataset.embedLoaded === 'true') return;
      // L'apercu est garde pour revenir si le consentement est retire.
      if (!this.apercus) this.apercus = new WeakMap();
      this.apercus.set(box, Array.from(box.childNodes));
      box.dataset.embedLoaded = 'true';
      const iframe = document.createElement('iframe');
      iframe.className = 'embed-tiers__frame';
      iframe.src = box.dataset.embedSrc;
      iframe.title = box.dataset.embedTitle || '';
      iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
      iframe.setAttribute('allowfullscreen', '');
      box.replaceChildren(iframe);
      if (focus) iframe.focus();
      box.dispatchEvent(new CustomEvent('embed:loaded', { bubbles: true }));
    }
  };

  // ============================================
  // ZOOM PRODUIT
  // ============================================
  const ProductZoom = {
    init() {
      this.modal = document.getElementById('ProductZoom');
      if (!this.modal || this.bound) return;
      this.bound = true;
      this.image = document.getElementById('ProductZoomImage');

      document.addEventListener('click', (e) => {
        if (e.target.closest('.product-gallery__zoom')) {
          const active = document.querySelector('.product-gallery__slide.is-active img');
          if (active && !this.image) {
            this.image = document.createElement('img');
            this.image.className = 'product-zoom__image';
            this.image.id = 'ProductZoomImage';
            this.image.width = 1200;
            this.image.height = 1600;
            this.modal.appendChild(this.image);
          }
          if (active && this.image) {
            // srcset et sizes avec la source : le navigateur choisit la
            // largeur utile a l'ecran au lieu de la seule URL de 2000 px.
            this.image.srcset = active.dataset.zoomSrcset || active.srcset || '';
            this.image.sizes = '90vw';
            this.image.src = active.dataset.zoomSrc || active.src;
            this.image.alt = active.alt || '';
            this.lastFocus = document.activeElement;
            this.modal.classList.add('is-active');
            this.modal.setAttribute('aria-hidden', 'false');
            utils.lockScroll(true);
            utils.trapFocus(this.modal, this.modal.querySelector('.product-zoom__close'));
          }
          return;
        }
        if (e.target.closest('.product-zoom__close') || e.target === this.modal) this.close();
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        // Echap deja consomme par un calque du dessus (tiroir panier) : sans
        // ce test, ce calque devenait « du dessus » des la fermeture du
        // premier et se fermait sur le MEME Echap (mesure 1.9.2).
        if (e.defaultPrevented) return;
        if (!this.modal.classList.contains('is-active')) return;
        if (!utils.echapPourMoi(this.modal)) return;
        e.preventDefault();
        this.close();
      });
    },

    close() {
      this.modal.classList.remove('is-active');
      this.modal.setAttribute('aria-hidden', 'true');
      utils.lockScroll(false);
      utils.releaseFocus(this.modal);
      utils.focusBack(this.lastFocus, '.product-gallery__zoom');
    }
  };

  // ============================================
  // FILTRES COLLECTION
  // ============================================
  const CollectionFilters = {
    init(scope) {
      // La page de resultats de recherche a les memes filtres et le meme tri
      // que la collection : le module sert aux deux.
      const section = (scope || document).querySelector(
        '[data-section-type="collection"], [data-section-type="search"]'
      );
      if (!section || section.dataset.filtersBound === 'true') return;
      section.dataset.filtersBound = 'true';
      this.section = section;

      this.filters = section.querySelector('[data-filters]');
      this.overlay = section.querySelector('[data-filter-overlay]');
      this.productsGrid = section.querySelector('[data-products-grid]');

      // Sur bureau (990 px et plus) le panneau de filtres est visible en
      // permanence : le masquer aux lecteurs d'ecran rendait les filtres
      // inaccessibles (axe : aria-hidden-focus). En dessous c'est un tiroir,
      // masque tant qu'il est ferme.
      // Ecouteurs poses hors de la section (document, requete media) : ceux
      // d'un rendu precedent (editeur) sont retires par leur signal, jamais
      // empiles d'un rechargement a l'autre.
      this.escapeController?.abort();
      this.escapeController = new AbortController();
      this.drawerQuery = window.matchMedia('(max-width: 989px)');
      this.syncFiltersHidden();
      this.drawerQuery.addEventListener('change', () => this.syncFiltersHidden(), { signal: this.escapeController.signal });
      this.suivreBarre(section);

      section.addEventListener('click', (e) => {
        if (e.target.closest('[data-filter-toggle]')) return this.openFilters();
        if (e.target.closest('[data-filter-close]') || e.target.closest('[data-filter-overlay]')) {
          return this.closeFilters();
        }

        const groupTitle = e.target.closest('[data-filter-toggle-group]');
        if (groupTitle) {
          const group = groupTitle.closest('.collection-filters__group');
          const collapsed = group.classList.toggle('is-collapsed');
          groupTitle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
          return;
        }

        const layoutBtn = e.target.closest('[data-layout]');
        if (layoutBtn) {
          this.section.querySelectorAll('[data-layout]').forEach((b) => {
            b.classList.remove('is-active');
            b.setAttribute('aria-pressed', 'false');
          });
          layoutBtn.classList.add('is-active');
          layoutBtn.setAttribute('aria-pressed', 'true');
          this.productsGrid?.classList.toggle(
            'collection-grid__products--list',
            layoutBtn.dataset.layout === 'list'
          );
        }
      });

      // Filtres et tri s'appliquent par leur bouton d'envoi (WCAG 3.2.2) :
      // changer une case ou la liste de tri ne recharge plus la page. Le
      // bouton dit a l'avance combien de produits il affichera : le nombre
      // est redemande a Shopify (rendu de section) a chaque changement.
      this.form = section.querySelector('[data-filter-form]');
      this.applyBtn = section.querySelector('[data-filter-apply]');
      if (this.form && this.applyBtn) {
        this.form.addEventListener('change', utils.debounce(() => this.updateApplyCount(), 300));
      }

      // Un seul ecouteur Echap par panneau : celui d'un rendu precedent de la
      // section (editeur) est retire par son signal (pose plus haut).
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape') return;
          if (e.defaultPrevented) return;
          if (!this.filters || !this.filters.classList.contains('is-open')) return;
          if (!utils.echapPourMoi(this.filters)) return;
          e.preventDefault();
          this.closeFilters();
        },
        { signal: this.escapeController.signal }
      );
    },

    /**
     * Barre de tri et de filtres collee sous l'en-tete (sous 990 px) : sa
     * hauteur part dans --collection-toolbar-height (marge de defilement de la
     * page, sections/main-collection-product-grid.liquid) et le focus qui
     * tombe dessous est degage (FocusCollant).
     */
    suivreBarre(section) {
      const barre = section.querySelector('.collection-grid__header');
      if (!barre) return;
      const poser = () => {
        document.documentElement.style.setProperty('--collection-toolbar-height', `${barre.offsetHeight}px`);
      };
      poser();
      this.barreObservee?.disconnect();
      if ('ResizeObserver' in window) {
        this.barreObservee = new ResizeObserver(poser);
        this.barreObservee.observe(barre);
      }
      FocusCollant.surveiller(barre);
    },

    async updateApplyCount() {
      const sectionId = this.section && this.section.dataset.sectionId;
      if (!sectionId || !this.form || !this.applyBtn || !strings.applyFiltersCount) return;
      const url = new URL(window.location.pathname, window.location.origin);
      new FormData(this.form).forEach((valeur, nom) => {
        if (valeur !== '') url.searchParams.append(nom, valeur);
      });
      url.searchParams.set('section_id', sectionId);
      this.countController?.abort();
      this.countController = new AbortController();
      try {
        const response = await fetch(url.toString(), { signal: this.countController.signal });
        if (!response.ok) return;
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const compteur = doc.querySelector('[data-products-count]');
        if (!compteur) return;
        const n = parseInt(compteur.dataset.productsCount, 10);
        if (Number.isNaN(n)) return;
        this.applyBtn.textContent = utils.pluralString(strings.applyFiltersCount, n);
      } catch (error) {
        // Requete annulee ou reseau coupe : le bouton garde son texte, le
        // formulaire part quand meme a l'envoi.
      }
    },

    openFilters() {
      this.lastFocus = document.activeElement;
      // L'etat du declencheur suit l'etat du panneau : il restait
      // aria-expanded="false" panneau ouvert comme ferme.
      document.querySelector('[data-filter-toggle]')?.setAttribute('aria-expanded', 'true');
      this.filters?.classList.add('is-open');
      this.filters?.setAttribute('aria-hidden', 'false');
      this.overlay?.classList.add('is-visible');
      utils.setDialog(this.filters, true);
      utils.lockScroll(true);
      if (this.filters) utils.trapFocus(this.filters, this.filters.querySelector('[data-filter-close]'));
      // Tiroir (sous 990 px) : Retour le ferme.
      if (this.drawerQuery && this.drawerQuery.matches) HistoryOverlay.ouvert('filtres', () => this.closeFilters());
    },

    syncFiltersHidden() {
      if (!this.filters) return;
      const open = this.filters.classList.contains('is-open');
      if (this.drawerQuery && this.drawerQuery.matches && !open) this.filters.setAttribute('aria-hidden', 'true');
      else this.filters.removeAttribute('aria-hidden');
    },

    closeFilters() {
      HistoryOverlay.ferme('filtres');
      document.querySelector('[data-filter-toggle]')?.setAttribute('aria-expanded', 'false');
      this.filters?.classList.remove('is-open');
      this.syncFiltersHidden();
      this.overlay?.classList.remove('is-visible');
      utils.setDialog(this.filters, false);
      utils.lockScroll(false);
      utils.releaseFocus(this.filters);
      utils.focusBack(this.lastFocus, '[data-filter-toggle]');
    }
  };

  // ============================================
  // RECHERCHE PREDICTIVE (combobox + listbox)
  // ============================================
  /**
   * Amelioration progressive du champ de la superposition de recherche.
   * Sans JavaScript, ou si la recherche predictive est desactivee dans
   * l'editeur (aucun [data-predictive-search] rendu), le formulaire envoie
   * simplement vers /search.
   *
   * Les resultats sont rendus cote Shopify par sections/predictive-search.liquid
   * (Section Rendering API), donc traduits et formates par la boutique.
   * Motif WAI-ARIA : le focus reste dans le champ, l'option active est
   * designee par aria-activedescendant.
   */
  const PredictiveSearch = {
    MIN_CHARS: 2,
    DELAY: 250,

    init() {
      const panel = document.querySelector('[data-predictive-search]');
      const input = document.querySelector('[data-predictive-search-input]');
      if (!panel || !input || !routes.predictive_search_url) return;
      // Deja branche sur ces elements (initAll est rappele par l'editeur).
      if (panel === this.panel && input === this.input) return;

      this.abort();
      this.panel = panel;
      this.input = input;
      this.list = panel.querySelector('[data-predictive-search-list]');
      this.empty = panel.querySelector('[data-predictive-search-empty]');
      this.status = document.querySelector('[data-predictive-search-status]');
      this.cache = new Map();
      this.activeIndex = -1;
      this.lastTerms = '';
      if (!this.list) return;

      const hint = document.getElementById('PredictiveSearchHint');
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-haspopup', 'listbox');
      input.setAttribute('aria-expanded', 'false');
      input.setAttribute('aria-controls', this.list.id);
      input.setAttribute('autocomplete', 'off');
      if (hint) input.setAttribute('aria-describedby', hint.id);

      input.addEventListener('input', () => this.onInput());
      input.addEventListener('keydown', (e) => this.onKeydown(e));
      input.addEventListener('focus', () => this.onFocus());
      input.addEventListener('blur', (e) => {
        if (this.panel.contains(e.relatedTarget)) return;
        this.close();
      });
      // Un clic dans la liste (option, barre de defilement) ne doit pas retirer
      // le focus du champ : sinon le blur ferme la liste avant que le clic
      // n'atteigne le lien.
      panel.addEventListener('mousedown', (e) => e.preventDefault());
    },

    onInput() {
      // Le visiteur tape : la recopie d'une suggestion n'est plus a defaire.
      this.typed = null;
      clearTimeout(this.timer);
      // L'option active correspondait a l'ancien texte : Entree doit maintenant
      // lancer la recherche du nouveau, pas ouvrir un resultat perime.
      this.setActive(-1);
      const terms = this.input.value.trim();
      if (terms.length < this.MIN_CHARS) {
        this.abort();
        this.clear();
        return;
      }
      this.timer = setTimeout(() => this.request(terms), this.DELAY);
    },

    onFocus() {
      // Retour dans le champ (reouverture de la superposition, Tab arriere) :
      // on rouvre la liste si elle correspond toujours au texte saisi.
      if (this.list.children.length && this.input.value.trim() === this.lastTerms) this.open();
    },

    abort() {
      clearTimeout(this.timer);
      if (this.controller) this.controller.abort();
      this.controller = null;
    },

    async request(terms) {
      if (this.cache.has(terms)) {
        this.render(terms, this.cache.get(terms));
        return;
      }
      // Une seule requete a la fois : la precedente est obsolete.
      if (this.controller) this.controller.abort();
      const controller = new AbortController();
      this.controller = controller;

      const url = new URL(routes.predictive_search_url, window.location.origin);
      url.searchParams.set('q', terms);
      url.searchParams.set('section_id', 'predictive-search');
      url.searchParams.set('resources[type]', 'query,product,collection,page,article');
      url.searchParams.set('resources[limit]', '4');
      url.searchParams.set('resources[limit_scope]', 'each');
      // Produits epuises en fin de liste plutot que caches : le client les
      // trouve, sans qu'ils passent devant ce qui est disponible.
      url.searchParams.set('resources[options][unavailable_products]', 'last');

      // Limite de debit atteinte (429) : on attend le delai que Shopify donne
      // (Retry-After) avant toute nouvelle requete, au lieu de repartir en rafale.
      if (this.retryAt && Date.now() < this.retryAt) {
        this.showError();
        return;
      }

      try {
        const response = await fetch(url.toString(), { signal: controller.signal });
        if (!response.ok) {
          // 429 : on retient le delai de Shopify ; toute erreur passe par le
          // catch, qui affiche et annonce le message.
          if (response.status === 429) {
            const attente = parseInt(response.headers.get('Retry-After') || '1', 10);
            this.retryAt = Date.now() + (Number.isNaN(attente) ? 1 : attente) * 1000;
          }
          throw new Error(`Predictive search failed: ${response.status}`);
        }
        const html = await response.text();
        this.cache.set(terms, html);
        // Le texte a change pendant la requete : ce resultat n'est plus le bon.
        if (this.input.value.trim() !== terms) return;
        this.render(terms, html);
      } catch (error) {
        if (error.name === 'AbortError') return;
        // Avant, l'echec etait muet : la liste se vidait, rien n'etait affiche
        // ni annonce, et le client croyait qu'il n'y avait aucun resultat.
        this.showError();
      } finally {
        if (this.controller === controller) this.controller = null;
      }
    },

    /** Affiche ET annonce l'echec de la recherche predictive. */
    showError() {
      if (!this.list) return;
      this.list.replaceChildren();
      this.lastTerms = '';
      this.setActive(-1);
      const message = strings.searchError || '';
      if (this.empty && message) {
        this.empty.textContent = message;
        this.empty.hidden = false;
        if (this.panel) this.panel.hidden = false;
        this.input.setAttribute('aria-expanded', 'true');
        this.announce(message);
      } else {
        this.close();
      }
    },

    render(terms, html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const results = doc.querySelector('[data-predictive-search-results]');
      const source = results && results.querySelector('[data-predictive-search-options]');
      if (!results || !source) {
        this.clear();
        return;
      }

      const nodes = Array.from(source.children).map((node) => document.importNode(node, true));
      this.list.replaceChildren(...nodes);
      this.lastTerms = terms;

      const count = parseInt(results.dataset.count, 10) || 0;
      const status = results.dataset.status || '';
      if (this.empty) {
        this.empty.textContent = count ? '' : status;
        this.empty.hidden = count > 0;
      }

      this.typed = null;
      this.setActive(-1);
      // Superposition fermee entre-temps : on garde les resultats sans les ouvrir.
      if (document.activeElement !== this.input) return;
      this.open();
      this.announce(status);
    },

    options() {
      return this.list ? Array.from(this.list.querySelectorAll('[role="option"]')) : [];
    },

    isOpen() {
      return Boolean(this.panel) && !this.panel.hidden;
    },

    open() {
      if (!this.panel) return;
      this.panel.hidden = false;
      this.input.setAttribute('aria-expanded', 'true');
    },

    close() {
      if (!this.panel) return;
      this.panel.hidden = true;
      this.input.setAttribute('aria-expanded', 'false');
      this.setActive(-1);
    },

    clear() {
      if (!this.list) return;
      this.list.replaceChildren();
      this.lastTerms = '';
      if (this.empty) {
        this.empty.textContent = '';
        this.empty.hidden = true;
      }
      this.close();
      if (this.status) this.status.textContent = '';
    },

    /** Vide puis remplit la region : sans ce temps mort, rien n'est annonce. */
    announce(message) {
      if (!this.status) return;
      this.status.textContent = '';
      window.requestAnimationFrame(() => {
        this.status.textContent = message;
      });
    },

    setActive(index) {
      const options = this.options();
      this.activeIndex = index >= 0 && index < options.length ? index : -1;
      options.forEach((option, i) => {
        const active = i === this.activeIndex;
        option.classList.toggle('is-active', active);
        option.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (this.activeIndex < 0) {
        this.input?.removeAttribute('aria-activedescendant');
        // Retour a la saisie : le champ reprend le texte tape.
        if (this.input && this.typed != null) this.input.value = this.typed;
        this.typed = null;
        return;
      }
      const current = options[this.activeIndex];
      this.input.setAttribute('aria-activedescendant', current.id);
      // La suggestion active est recopiee dans le champ (le texte tape est
      // garde pour y revenir).
      const titre = current.querySelector('.predictive-search__title');
      if (titre && this.input) {
        if (this.typed == null) this.typed = this.input.value;
        this.input.value = titre.textContent.trim();
      }
      current.scrollIntoView({ block: 'nearest' });
    },

    onKeydown(e) {
      // Saisie en cours dans un IME (accents composes, japonais...) : Entree,
      // Echap et les fleches appartiennent a l'IME, pas a la liste.
      if (e.isComposing || e.keyCode === 229) return;
      const options = this.options();
      // Les fleches ne rouvrent la liste que si elle correspond au texte du
      // champ : Echap, en fermant la superposition, vide le champ de recherche
      // (comportement du navigateur, sans evenement input) et laisse l'ancienne
      // liste en place.
      const saisie = this.typed != null ? this.typed : this.input.value;
      const current = options.length > 0 && saisie.trim() === this.lastTerms;
      switch (e.key) {
        case 'ArrowDown':
          if (!current) return;
          e.preventDefault();
          if (!this.isOpen()) this.open();
          this.setActive(this.activeIndex + 1 >= options.length ? 0 : this.activeIndex + 1);
          break;
        case 'ArrowUp':
          if (!current) return;
          e.preventDefault();
          if (!this.isOpen()) this.open();
          this.setActive(this.activeIndex <= 0 ? options.length - 1 : this.activeIndex - 1);
          break;
        case 'Enter': {
          // Aucune option active : le formulaire classique part vers /search.
          if (!this.isOpen() || this.activeIndex < 0) return;
          const option = options[this.activeIndex];
          if (!option || !option.href) return;
          e.preventDefault();
          window.location.assign(option.href);
          break;
        }
        case 'Escape':
        case 'Esc':
          // Premier Echap : ferme la liste seulement. Le suivant remonte
          // jusqu'au header, qui ferme la superposition comme avant.
          if (!this.isOpen()) return;
          e.preventDefault();
          e.stopPropagation();
          this.close();
          break;
        case 'Tab':
          this.close();
          break;
        default:
          break;
      }
    }
  };

  // ============================================
  // HEADER : menu mobile, recherche, scroll
  // ============================================
  const Header = {
    init() {
      this.el = document.querySelector('.header');
      this.menu = document.querySelector('[data-mobile-menu]');
      this.menuOverlay = document.querySelector('[data-menu-overlay]');
      this.search = document.querySelector('[data-search-overlay]');

      this.publishHeight();
      this.condenseNav();

      if (!this.bound) {
        this.bindEvents();
        this.bindScroll();
        this.bound = true;
      }
    },

    /**
     * Replie le menu principal quand il NE TIENT PAS, au lieu de n'obeir qu'a
     * la largeur de la fenetre.
     *
     * Mesure 1.7.2 (cas « menu-une-ligne ») : l'unique regle de repli du theme
     * etait @media (max-width: 989px), donc a 1024 px avec 8 entrees la
     * navigation de bureau restait affichee et s'ecrasait — 7 a 14 lignes par
     * entree, libelles a 10-11 px de large, texte coupe lettre par lettre, et
     * le texte empile sortait de la boite de l'en-tete (top a -20 px). Un menu
     * assez long ne tient pas davantage a 1440 px : le repli doit se mesurer.
     *
     * La place disponible se calcule sur .header__inner moins le logo et les
     * actions, et JAMAIS sur .header__nav : la classe posee ici met
     * .header__nav en display: none, donc sa largeur vaudrait 0 et l'etat se
     * mesurerait lui-meme (le menu resterait replie pour toujours).
     */
    condenseNav() {
      const header = this.el;
      if (!header) return;

      const inner = header.querySelector('.header__inner');
      const nav = header.querySelector('.header__nav');
      const list = nav?.querySelector('.header__nav-list');
      if (!inner || !nav || !list) return;

      const measure = () => {
        // LA PLACE DISPONIBLE = .header__inner MOINS TOUS SES AUTRES ENFANTS,
        // gouttieres comprises.
        //
        // Mesure 1.8.1 (audit bilingue) : ce calcul ne retirait que le logo et
        // les actions. Il oubliait .header__markets (sections/header.liquid:204,
        // rendu des que la boutique a plusieurs marches ou langues — ici FR/BE
        // et FR/EN) et les gouttieres de .header__inner (gap: 1rem,
        // assets/theme.css:1042, qui gagne sur la regle sans gap de la :172).
        // Il annoncait 1109 px de place pour 874 px reels : a 1440 px avec un
        // menu de 8 entrees, « is-nav-condensed » n'etait pas pose, et
        // .header__inner servait 1376 px pour un scrollWidth de 1596 px en FR —
        // .header__markets sortait de 252 px et ses libelles se repliaient sur
        // 3 a 4 lignes dans un en-tete reste a 71 px. A 1280 et 1024 px le repli
        // se declenchait bien : le defaut ne se voyait qu'en grand.
        //
        // On SOMME les autres enfants au lieu de les nommer : un enfant ajoute
        // plus tard a .header__inner ne rouvrira pas le defaut. Un enfant en
        // display: none ne prend ni largeur ni gouttiere (le bouton de menu
        // mobile, masque a cette largeur).
        const gap = parseFloat(getComputedStyle(inner).columnGap) || 0;
        let occupe = 0;
        let rendus = 0;
        for (const enfant of inner.children) {
          if (getComputedStyle(enfant).display === 'none') continue;
          rendus += 1;
          if (enfant !== nav) occupe += enfant.offsetWidth;
        }
        const place = inner.clientWidth - occupe - Math.max(0, rendus - 1) * gap;
        // scrollWidth de la liste = la largeur dont les entrees ont besoin,
        // puisque flex-shrink: 0 et white-space: nowrap les empechent de
        // retrecir ou de se replier (assets/theme.css, .header__nav-list).
        const besoin = list.scrollWidth;
        // Marge de securite : la liste est centree, donc elle a besoin d'un peu
        // d'air de chaque cote pour ne pas toucher le logo ni les actions.
        const condense = place > 0 && besoin > place - 32;
        header.classList.toggle('is-nav-condensed', condense);
      };

      measure();

      if (this.navWatched) return;
      this.navWatched = true;
      // La mesure doit se faire a l'etat DEPLIE, sinon .header__nav est en
      // display: none et son contenu n'a plus de largeur. Deplier et mesurer
      // dans le MEME tour (getComputedStyle force la mise en page) : rien ne
      // se peint deplie.
      //
      // Mesure 1.9.2 (cas menu-une-ligne, largeur atteinte depuis 1440) : la
      // liste etait observee elle aussi. Replier la liste change sa taille,
      // ce qui relancait l'observateur, qui depliait, et ainsi de suite a
      // chaque image : en-tete deplie et deborde de 298 a 670 px a 1280 et
      // 1024 au moment de la lecture. Seule la largeur de .header__inner
      // compte, et elle ne bouge pas quand le menu se replie.
      let largeur = inner.clientWidth;
      const remesurer = () => {
        if (inner.clientWidth === largeur) return;
        largeur = inner.clientWidth;
        header.classList.remove('is-nav-condensed');
        measure();
      };
      if ('ResizeObserver' in window) {
        new ResizeObserver(remesurer).observe(inner);
        // La liste reste observee pour un menu qui grandit apres coup (entrees
        // ajoutees, libelles traduits : 166 px de debordement a 1440, mesure
        // 1.9.2), mais seulement DEPLIEE : replie, sa taille tombe a 0 par
        // notre fait, et y repondre relancait la boucle decrite plus haut.
        new ResizeObserver(() => {
          if (header.classList.contains('is-nav-condensed')) return;
          measure();
        }).observe(list);
      } else {
        window.addEventListener('resize', remesurer);
      }
      // Le besoin de la liste change une fois les polices chargees : on
      // remesure alors une fois (c'etait le role de l'observation de la liste).
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready
          .then(() => {
            header.classList.remove('is-nav-condensed');
            measure();
          })
          .catch(() => {
            /* polices indisponibles : la mesure faite au chargement reste valable */
          });
      }
    },

    /**
     * Publie la hauteur REELLE du header en variable CSS : sur l'accueil, le
     * premier bloc remonte de cette hauteur pour passer sous le header
     * transparent. Elle depend de la taille du logo reglee par le marchand,
     * donc elle se mesure au lieu de se deviner (le defaut CSS, 71 px, ne sert
     * qu'avant le premier calcul et sans JavaScript).
     */
    publishHeight() {
      const header = this.el;
      if (!header) return;

      const set = () => {
        document.documentElement.style.setProperty('--header-height', `${header.offsetHeight}px`);
      };
      set();

      if (this.heightWatched) return;
      this.heightWatched = true;
      if ('ResizeObserver' in window) {
        new ResizeObserver(set).observe(header);
      } else {
        window.addEventListener('resize', set, { passive: true });
      }
    },

    bindEvents() {
      document.addEventListener('click', (e) => {
        // --- Menu mobile ---
        const menuToggle = e.target.closest('[data-menu-toggle]');
        if (menuToggle) {
          this.menu?.classList.contains('is-open') ? this.closeMenu() : this.openMenu();
          return;
        }
        if (e.target.closest('[data-menu-close]') || e.target.closest('[data-menu-overlay]')) {
          this.closeMenu();
          return;
        }

        const submenuToggle = e.target.closest('[data-submenu-toggle]');
        if (submenuToggle) {
          const expanded = submenuToggle.getAttribute('aria-expanded') === 'true';
          submenuToggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
          const sublist = document.getElementById(submenuToggle.getAttribute('aria-controls'));
          if (sublist) sublist.hidden = expanded;
          return;
        }

        // --- Recherche ---
        if (e.target.closest('[data-search-toggle]')) {
          this.openSearch();
          return;
        }
        if (e.target.closest('[data-search-close]') || e.target === this.search) {
          this.closeSearch();
          return;
        }

        // --- Sous-menus desktop : le bouton voisin du lien les ouvre et les
        // ferme, a la souris, au doigt et au clavier ---
        const dropdown = e.target.closest('[data-dropdown-trigger]');
        if (dropdown) {
          const item = dropdown.closest('.header__nav-item');
          const ouvert = dropdown.getAttribute('aria-expanded') === 'true';
          dropdown.setAttribute('aria-expanded', ouvert ? 'false' : 'true');
          item?.classList.toggle('is-open', !ouvert);
          item?.classList.toggle('is-closed-by-esc', ouvert);
          return;
        }
        if (!dropdown) {
          document.querySelectorAll('[data-dropdown-trigger][aria-expanded="true"]').forEach((el) => {
            el.setAttribute('aria-expanded', 'false');
            el.closest('.header__nav-item')?.classList.remove('is-open', 'is-closed-by-esc');
          });
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        // Echap deja consomme par le tiroir panier, ferme en phase de capture :
        // le menu ou la recherche dessous restaient sinon a fermer sur le meme
        // Echap (superposes-echap-multiple, mesure 1.9.2).
        if (e.defaultPrevented) return;
        // UN SEUL CALQUE PAR ECHAP. Les deux « if » successifs d'avant
        // fermaient le menu ET la recherche d'un seul coup quand les deux
        // etaient ouverts (mesure de l'audit de parcours 1.8.1). On ne ferme
        // que le calque du dessus : la pile des pieges a focus en donne
        // l'ordre, et chaque Echap ne descend que d'un cran.
        const menuOuvert = this.menu && this.menu.classList.contains('is-open');
        const rechercheOuverte = this.search && this.search.classList.contains('is-active');
        const dessus = utils.focusTraps[utils.focusTraps.length - 1];
        if (dessus === this.search && rechercheOuverte) {
          e.preventDefault();
          this.closeSearch();
          return;
        }
        if (dessus === this.menu && menuOuvert) {
          e.preventDefault();
          this.closeMenu();
          return;
        }
        // Un autre calque est au-dessus (vue rapide, tiroir) : c'est a lui.
        if (dessus) return;
        // Pile vide (un panneau ouvert sans piege) : on ferme celui qui est
        // ouvert, un seul.
        if (rechercheOuverte) {
          e.preventDefault();
          this.closeSearch();
          return;
        }
        if (menuOuvert) {
          e.preventDefault();
          this.closeMenu();
        }
      });

      // Sous-menus desktop : ouverture au focus clavier
      document.querySelectorAll('.header__nav-item--has-dropdown').forEach((item) => {
        const trigger = item.querySelector('[data-dropdown-trigger]');
        item.addEventListener('focusin', () => {
          // Rouvrir serait repartir contre Echap : le declencheur garde le focus
          // apres une fermeture au clavier, et focusin se rejoue sur lui.
          if (item.classList.contains('is-closed-by-esc')) return;
          item.classList.add('is-open');
          trigger?.setAttribute('aria-expanded', 'true');
        });
        item.addEventListener('focusout', (e) => {
          if (!item.contains(e.relatedTarget)) {
            item.classList.remove('is-closed-by-esc');
            item.classList.remove('is-open');
            trigger?.setAttribute('aria-expanded', 'false');
          }
        });
        // Echap ferme le sous-menu et rend le focus au declencheur (WCAG 2.1.1) :
        // sans lui, le focus restait dans un panneau que rien ne fermait.
        item.addEventListener('keydown', (e) => {
          if (e.key !== 'Escape') return;
          if (!item.classList.contains('is-open')) return;
          item.classList.add('is-closed-by-esc');
          item.classList.remove('is-open');
          trigger?.setAttribute('aria-expanded', 'false');
          trigger?.focus();
        });
      });
    },

    /**
     * Semantique de fenetre modale, posee A L'OUVERTURE seulement : le menu
     * mobile, la recherche et les filtres sont des panneaux modaux une fois
     * ouverts, mais les filtres restent une colonne ordinaire sur bureau — un
     * role="dialog" ecrit en dur dans le balisage y serait faux.
     */
    openMenu() {
      if (!this.menu) return;
      // Premiere ouverture : la liste du tiroir est construite depuis son
      // <template> (sections/header.liquid).
      const liste = this.menu.querySelector('[data-mobile-menu-list]');
      const modele = this.menu.querySelector('template[data-mobile-menu-template]');
      if (liste && modele && !liste.children.length) liste.appendChild(modele.content.cloneNode(true));
      this.lastFocus = document.activeElement;
      this.menu.classList.add('is-open');
      this.menu.setAttribute('aria-hidden', 'false');
      this.menuOverlay?.classList.add('is-visible');
      document.querySelector('[data-menu-toggle]')?.setAttribute('aria-expanded', 'true');
      utils.setDialog(this.menu, true);
      utils.lockScroll(true);
      utils.trapFocus(this.menu, this.menu.querySelector('[data-menu-close]'));
    },

    closeMenu() {
      if (!this.menu) return;
      this.menu.classList.remove('is-open');
      this.menu.setAttribute('aria-hidden', 'true');
      this.menuOverlay?.classList.remove('is-visible');
      document.querySelector('[data-menu-toggle]')?.setAttribute('aria-expanded', 'false');
      utils.setDialog(this.menu, false);
      utils.lockScroll(false);
      utils.releaseFocus(this.menu);
      utils.focusBack(this.lastFocus, '[data-menu-toggle]');
    },

    openSearch() {
      if (!this.search) return;
      this.searchLastFocus = document.activeElement;
      this.search.classList.add('is-active');
      this.search.setAttribute('aria-hidden', 'false');
      document.querySelector('[data-search-toggle]')?.setAttribute('aria-expanded', 'true');
      utils.setDialog(this.search, true);
      utils.lockScroll(true);
      utils.trapFocus(this.search, this.search.querySelector('.search-overlay__input'));
    },

    closeSearch() {
      if (!this.search) return;
      PredictiveSearch.abort();
      PredictiveSearch.close();
      this.search.classList.remove('is-active');
      this.search.setAttribute('aria-hidden', 'true');
      document.querySelector('[data-search-toggle]')?.setAttribute('aria-expanded', 'false');
      utils.setDialog(this.search, false);
      utils.lockScroll(false);
      utils.releaseFocus(this.search);
      utils.focusBack(this.searchLastFocus, '[data-search-toggle]');
    },

    /**
     * Le header transparent (accueil) doit redevenir opaque des qu'on scrolle,
     * sinon le texte blanc se retrouve sur le fond clair de la page.
     */
    bindScroll() {
      const header = this.el;
      if (!header) return;
      const isTransparentHome = header.hasAttribute('data-transparent-home');

      const onScroll = () => {
        const scrolled = window.pageYOffset > 60;
        header.classList.toggle('is-scrolled', scrolled);
        if (isTransparentHome) header.classList.toggle('header--transparent', !scrolled);
      };

      let ticking = false;
      window.addEventListener(
        'scroll',
        () => {
          if (ticking) return;
          ticking = true;
          window.requestAnimationFrame(() => {
            onScroll();
            ticking = false;
          });
        },
        { passive: true }
      );
      onScroll();
    }
  };

  // ============================================
  // ANIMATIONS AU SCROLL
  // ============================================
  const Animations = {
    init() {
      // Marque le demarrage : le repli du layout (4 s) ne reveille plus rien.
      document.documentElement.classList.add('animations-ready');
      const elements = document.querySelectorAll('[data-animate]:not(.is-visible)');
      if (!elements.length) return;

      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || !('IntersectionObserver' in window)) {
        elements.forEach((el) => el.classList.add('is-visible'));
        return;
      }

      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-visible');
              observer.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.1, rootMargin: '0px 0px 15% 0px' }
      );

      elements.forEach((el) => observer.observe(el));
    }
  };

  // ============================================
  // PRODUITS RECOMMANDES (API Shopify)
  // ============================================
  const Recommendations = {
    async init(scope) {
      const container = (scope || document).querySelector('[data-recommendations]');
      if (!container || container.dataset.loaded === 'true') return;
      container.dataset.loaded = 'true';

      // La section ne se replie que si la reponse ne ramene aucun produit :
      // tant qu'on ne sait pas, les cartes d'attente gardent la place.
      const collapse = () => {
        const section = container.closest('[data-section-id]');
        if (section) section.hidden = true;
      };

      // Requete echouee (hors ligne, erreur serveur) : la section se repliait
      // sans un mot, et ses cartes d'attente restaient dans le DOM (mesure
      // 1.9.2, parcours reseau coupe). On dit l'echec, dans une region annoncee.
      const fail = () => {
        if (!container.dataset.error) {
          collapse();
          return;
        }
        const message = document.createElement('p');
        message.className = 'related-products__error';
        message.setAttribute('role', 'status');
        message.textContent = container.dataset.error;
        container.replaceChildren(message);
      };

      try {
        const res = await fetch(container.dataset.url);
        if (!res.ok) {
          fail();
          return;
        }
        const html = await res.text();
        const fresh = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-recommendations]');
        if (!fresh || !fresh.querySelector('.product-card')) {
          collapse();
          return;
        }
        container.innerHTML = fresh.innerHTML;
        Wishlist.updateUI();
      } catch (e) {
        fail();
      }
    }
  };

  // ============================================
  // VIDEO DU HEROS
  // ============================================
  /**
   * Lecture automatique du héros, et bouton pour l'arrêter.
   *
   * L'attribut autoplay n'est pas dans le balisage : prefers-reduced-motion ne
   * se lit pas en Liquid, et la vidéo tournait en boucle malgré la préférence,
   * sans aucun moyen de l'arrêter (mesuré sur la démo). Même motif que
   * sections/video-banner.liquid.
   */
  const HeroVideo = {
    init() {
      const video = document.querySelector('[data-hero-video]');
      if (!video || video.dataset.heroBound === 'true') return;
      video.dataset.heroBound = 'true';

      const toggle = document.querySelector('[data-hero-video-toggle]');
      const iconPlay = toggle?.querySelector('[data-icon-play]');
      const iconPause = toggle?.querySelector('[data-icon-pause]');
      // Preference ECOUTEE, pas lue une seule fois : activee pendant la
      // visite, la video s'arrete ; retiree, la lecture reprend.
      const motion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
      const reduit = !!(motion && motion.matches);

      const sync = () => {
        if (!toggle) return;
        const joue = !video.paused;
        toggle.setAttribute('aria-label', joue ? toggle.dataset.labelPause : toggle.dataset.labelPlay);
        iconPause?.toggleAttribute('hidden', !joue);
        iconPlay?.toggleAttribute('hidden', joue);
      };

      if (reduit) {
        video.pause();
      } else {
        video.play().catch(() => {
          /* le navigateur peut refuser la lecture : le poster reste affiche */
        });
      }
      sync();

      video.addEventListener('play', sync);
      video.addEventListener('pause', sync);
      motion?.addEventListener?.('change', (e) => {
        if (e.matches) video.pause();
        else video.play().catch(() => {});
      });
      toggle?.addEventListener('click', () => {
        if (video.paused) {
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      });
    },
  };

  // ============================================
  // FOCUS APRES UN ENVOI DE FORMULAIRE
  // ============================================
  /**
   * Apres un envoi, Shopify renvoie la page avec une ancre (#contact_form,
   * #ContactForm…) ou un parametre (?customer_posted=true). Le navigateur
   * donne alors le focus a la cible de l'ancre, ce qui annulait l'ancien
   * attribut autofocus du bloc de message : mesure sur la demo, le focus restait sur
   * <body> apres une erreur de contact, de newsletter et de commentaire.
   *
   * On le repose donc en JavaScript, sur le premier message rendu par la page
   * (erreur d'abord, succes ensuite), sans defiler brutalement.
   */
  // ============================================
  // MESSAGES DE VALIDATION DANS LA LANGUE DE LA PAGE
  // ============================================
  /**
   * Les bulles natives de validation (champ requis, adresse mal formee,
   * longueur minimale) parlent la langue du NAVIGATEUR, pas celle de la page :
   * un navigateur en anglais sur /fr affichait « Please fill out this field ».
   * Chaque champ invalide recoit ici le message traduit du theme
   * (setCustomValidity), efface des que le visiteur corrige.
   */
  // ============================================
  // AFFICHER LE MOT DE PASSE
  // ============================================
  /**
   * Le bouton sous chaque champ de mot de passe (snippets/password-toggle)
   * bascule le champ en texte clair ; aria-pressed dit l'etat. La page mot de
   * passe de la boutique, sans assets/theme.js, a le meme code en ligne
   * (layout/password.liquid).
   */
  // ============================================
  // REALITE AUGMENTEE DES MODELES 3D
  // ============================================
  /**
   * Charge la fonction shopify-xr de Shopify quand la fiche a un modele 3D :
   * le bouton « Voir chez soi » ouvre le modele dans la piece du visiteur
   * (Quick Look sur iOS, Scene Viewer sur Android).
   */
  const ProductXR = {
    init() {
      const donnees = document.querySelector('script[data-product-models]');
      if (!donnees || this.charge || !window.Shopify || typeof window.Shopify.loadFeatures !== 'function') return;
      this.charge = true;
      window.Shopify.loadFeatures([
        {
          name: 'shopify-xr',
          version: '1.0',
          onLoad: (erreur) => {
            if (erreur || !window.ShopifyXR) return;
            try {
              window.ShopifyXR.addModels(JSON.parse(donnees.textContent));
              window.ShopifyXR.setupXRElements();
            } catch (error) {
              /* modele illisible : le bouton reste masque */
            }
          }
        }
      ]);
    }
  };

  // ============================================
  // AFFICHER PLUS DE PRODUITS
  // ============================================
  /**
   * Remplace la pagination numerotee par « Afficher plus » : la page suivante
   * est demandee a l'API de rendu de section, ses cartes sont ajoutees a la
   * grille, et l'adresse avance (pushState) pour que Retour depuis une fiche
   * ramene a la liste deja chargee jusque-la.
   */
  const LoadMore = {
    init(scope) {
      const bloc = (scope || document).querySelector('[data-load-more]');
      if (!bloc || bloc.dataset.lieChargement === 'true') return;
      bloc.dataset.lieChargement = 'true';
      const section = bloc.closest('[data-section-type="collection"]');
      if (!section) return;
      bloc.hidden = false;
      section.classList.add('collection-grid--charge-plus');
      bloc.addEventListener('click', async (e) => {
        const bouton = e.target.closest('[data-load-more-btn]');
        if (!bouton) return;
        e.preventDefault();
        if (bouton.getAttribute('aria-disabled') === 'true') return;
        const suivante = bouton.dataset.nextUrl;
        if (!suivante) return;
        bouton.setAttribute('aria-disabled', 'true');
        bouton.classList.add('is-loading');
        try {
          const url = new URL(suivante, window.location.origin);
          url.searchParams.set('section_id', section.dataset.sectionId);
          const reponse = await fetch(url.toString());
          if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);
          const doc = new DOMParser().parseFromString(await reponse.text(), 'text/html');
          const grille = section.querySelector('[data-products-grid]');
          const nouvelles = doc.querySelector('[data-products-grid]');
          if (!grille || !nouvelles) throw new Error('grille');
          const premiere = nouvelles.firstElementChild;
          grille.append(...Array.from(nouvelles.children));
          window.history.pushState({}, '', suivante);
          // Le focus va a la premiere carte ajoutee (son lien), pour
          // continuer la lecture la ou la liste s'est allongee.
          premiere?.querySelector('a[href]:not([tabindex="-1"])')?.focus();
          Animations.init();
          const prochaine = doc.querySelector('[data-load-more-btn]');
          if (prochaine && prochaine.dataset.nextUrl) {
            bouton.dataset.nextUrl = prochaine.dataset.nextUrl;
            bouton.href = prochaine.dataset.nextUrl;
            bouton.removeAttribute('aria-disabled');
          } else {
            bloc.remove();
          }
        } catch (error) {
          // Echec : la pagination numerotee revient, le lien de page marche.
          section.classList.remove('collection-grid--charge-plus');
          bloc.remove();
        } finally {
          bouton.classList.remove('is-loading');
        }
      });
    }
  };

  const PasswordToggle = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('click', (e) => {
        const bouton = e.target.closest('[data-password-toggle]');
        if (!bouton) return;
        const champ = document.getElementById(bouton.getAttribute('aria-controls'));
        if (!champ) return;
        const montre = champ.type === 'password';
        champ.type = montre ? 'text' : 'password';
        bouton.setAttribute('aria-pressed', montre ? 'true' : 'false');
      });
    }
  };

  const FieldValidity = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener(
        'invalid',
        (e) => {
          const champ = e.target;
          if (!champ || typeof champ.setCustomValidity !== 'function') return;
          const v = champ.validity;
          let message = '';
          if (v.valueMissing) message = strings.valueMissing;
          else if (v.typeMismatch) message = champ.type === 'email' ? strings.emailFormat : strings.typeMismatch;
          else if (v.tooShort && strings.tooShort) {
            message = utils.pluralString(strings.tooShort, champ.minLength).replace('[count]', String(champ.minLength));
          } else if (v.patternMismatch) message = strings.typeMismatch;
          if (message) champ.setCustomValidity(message);
        },
        true
      );
      const effacer = (e) => {
        const champ = e.target;
        if (champ && typeof champ.setCustomValidity === 'function') champ.setCustomValidity('');
        // Destinataire de carte cadeau corrige : son erreur serveur s'efface.
        if (champ && champ.matches && champ.matches('[name="properties[Recipient email]"]') && champ.hasAttribute('aria-invalid')) {
          champ.removeAttribute('aria-invalid');
          const zone = champ.form && champ.form.querySelector('[data-recipient-error]');
          if (zone) {
            zone.hidden = true;
            zone.textContent = '';
          }
        }
      };
      document.addEventListener('input', effacer, true);
      document.addEventListener('change', effacer, true);
    }
  };

  const FormFeedback = {
    init() {
      if (this.done) return;
      this.done = true;
      // La cible doit etre VISIBLE : un conteneur d'erreurs masque (autre
      // formulaire de la page) etait pris par querySelector, et focus() sur un
      // element masque ne fait rien, donc le focus restait sur <body>.
      const visible = (el) => !!(el && (el.offsetParent !== null || el.getClientRects().length));
      const candidats = Array.from(
        document.querySelectorAll('[data-focus-on-load][tabindex="-1"], [role="alert"][tabindex="-1"], [role="status"][tabindex="-1"]')
      );
      const cible =
        candidats.find((el) => el.hasAttribute('data-focus-on-load') && visible(el)) || candidats.find(visible);
      if (!cible) return;

      // Envoi refuse par le serveur : le titre de l'onglet commence par
      // « Error: » / « Erreur : », le premier echo d'un lecteur d'ecran.
      if (cible.classList.contains('form__error') && strings.errorTitle && !document.title.startsWith(strings.errorTitle.replace('[title]', ''))) {
        document.title = strings.errorTitle.replace('[title]', document.title);
      }

      // Le focus est repose PLUSIEURS FOIS, et la fenetre de 1.6.1 (rAF, load,
      // puis 120 ms) etait TROP COURTE : deux audits de la 1.6.1 ont mesure
      // document.activeElement === BODY a +1,2 s ET a +4,2 s sur les quatre
      // envois, alors qu'un focus() lance a la main prenait. Quelque chose
      // reprend donc le focus apres 120 ms (ancre #contact_form de Shopify,
      // montee des composants). On reessaie par pas de 150 ms pendant 2,1 s au
      // plus, et on S'ARRETE des que le visiteur agit : on ne lui vole jamais
      // le focus en cours de frappe ou de clic.
      let restant = 14;
      let abandon = false;
      const stopper = () => { abandon = true; };
      ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((nom) => {
        document.addEventListener(nom, stopper, { once: true, passive: true });
      });
      const poser = () => {
        if (abandon) return true;
        if (cible.contains(document.activeElement)) return true;
        cible.focus({ preventScroll: true });
        return cible.contains(document.activeElement);
      };
      const essayer = () => {
        if (poser() || restant <= 0) return;
        restant -= 1;
        setTimeout(essayer, 150);
      };
      essayer();
      window.addEventListener('load', essayer, { once: true });
      cible.scrollIntoView({ block: 'center', behavior: 'auto' });
    },
  };

  // ============================================
  // TEXTE ENRICHI DU MARCHAND
  // ============================================
  /**
   * Rend focalisable au clavier un tableau du marchand qui defile de cote.
   *
   * assets/theme.css fait defiler .rte table dans son cadre (display: block ;
   * overflow-x: auto) pour qu'un tableau large n'elargisse pas la page. Mais une
   * zone qui defile et ne peut pas prendre le focus n'est pas atteignable au
   * clavier seul : on ne peut pas en voir les colonnes de droite (WCAG 2.1.1,
   * axe scrollable-region-focusable). Les tableaux que le THEME rend portent
   * deja leur enveloppe focalisable (comparison.liquid:396,
   * size-guide.liquid:215) ; celui-ci vient de l'editeur de texte enrichi, donc
   * on l'habille apres coup.
   *
   * Seuls les tableaux qui DEBORDENT reellement reçoivent le focus : un tableau
   * qui tient dans son cadre n'a rien a faire dans l'ordre de tabulation.
   */
  const RichText = {
    init(scope) {
      const racine = scope && scope.querySelectorAll ? scope : document;
      for (const table of racine.querySelectorAll('.rte table:not([data-scroll-ready])')) {
        table.dataset.scrollReady = 'true';
        const juger = () => {
          const deborde = table.scrollWidth > table.clientWidth + 1;
          if (deborde) {
            table.setAttribute('tabindex', '0');
            table.setAttribute('role', 'region');
            if (strings.scrollableTable) table.setAttribute('aria-label', strings.scrollableTable);
          } else {
            table.removeAttribute('tabindex');
            table.removeAttribute('role');
            table.removeAttribute('aria-label');
          }
        };
        juger();
        // La largeur disponible change avec la fenetre : un tableau qui tient a
        // 1440 deborde a 390.
        if ('ResizeObserver' in window) new ResizeObserver(juger).observe(table);
      }
    },
  };

  /**
   * UN ARRET DE TABULATION DANS UNE ZONE QUI DEFILE ENTRE EN ENTIER.
   *
   * Mesure 1.9.2 (page des sections, 390, 320 et 400 %) : quand un bouton du
   * tableau comparatif prend le focus a moitie visible, Chromium ne fait pas
   * defiler la zone de cote — un tiers ou deux tiers du bouton restaient hors
   * de la zone (WCAG 2.4.12), et l'anneau du bouton mis en avant, rogne, ne
   * contrastait plus. scroll-padding-inline ne joue que si le navigateur
   * defile. On recadre donc la zone a la prise du focus, sans animation.
   */
  const ScrollFocus = {
    init() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('focusin', (e) => {
        const cible = e.target;
        if (!(cible instanceof Element)) return;
        const zone = cible.closest('.comparison__scroller, .size-guide__scroll, .rte table[tabindex]');
        if (!zone || zone === cible) return;
        const z = zone.getBoundingClientRect();
        const r = cible.getBoundingClientRect();
        const marge = parseFloat(getComputedStyle(zone).scrollPaddingInlineStart) || 0;
        let decalage = 0;
        if (r.left < z.left + marge) decalage = r.left - z.left - marge;
        else if (r.right > z.right - marge) decalage = r.right - z.right + marge;
        if (decalage) zone.scrollBy({ left: decalage, behavior: 'instant' });
      });
    }
  };

  // ============================================
  // INITIALISATION
  // ============================================
  function initAll(scope) {
    Header.init();
    PredictiveSearch.init();
    Cart.init();
    Wishlist.init();
    QuickView.init();
    Markets.init();
    ProductVariants.init(scope);
    VariantSwap.init();
    ThirdPartyEmbed.init();
    ScrollButtons.init();
    Marquee.init();
    AddressCountry.init(scope);
    CookiePreferences.init();
    ProductZoom.init();
    CollectionFilters.init(scope);
    Recommendations.init(scope);
    Pickup.init();
    Animations.init();
    HeroVideo.init();
    FieldValidity.init();
    PasswordToggle.init();
    ProductXR.init();
    LoadMore.init(scope);
    StdEvents.init();
    FormFeedback.init();
    RichText.init(scope);
    ScrollFocus.init();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initAll());
  } else {
    initAll();
  }

  /**
   * Rejoue les <script> en ligne d'une section rechargee.
   *
   * L'editeur remplace le balisage d'une section par innerHTML : un <script>
   * insere ainsi n'est JAMAIS execute par le navigateur. Les sections dont le
   * comportement vit dans un script en ligne (onglets, FAQ, compte a rebours,
   * diaporama, bandeau video) restaient donc inertes apres un rechargement —
   * mesure dans l'editeur : les quatre panneaux d'onglets s'empilaient et le
   * clic ne faisait plus rien.
   *
   * Chaque script est recree a l'identique, donc execute. Tous portent une
   * garde d'idempotence (data-*-init) : un double passage ne fait rien.
   */
  function rejoueScripts(scope) {
    if (!scope || !scope.querySelectorAll) return;
    scope.querySelectorAll('script:not([src]):not([type])').forEach((vieux) => {
      const neuf = document.createElement('script');
      neuf.textContent = vieux.textContent;
      vieux.parentNode.replaceChild(neuf, vieux);
    });
  }

  // Editeur de theme : e.target est le conteneur #shopify-section-*,
  // l'attribut data-section-type est sur un element interne.
  document.addEventListener('shopify:section:load', (e) => {
    rejoueScripts(e.target);
    initAll(e.target);
    Wishlist.updateUI();
  });

  document.addEventListener('shopify:section:unload', (e) => {
    if (e.target.querySelector('[data-mini-cart]')) Cart.drawer = null;
  });

  /**
   * Editeur de theme : choisir dans la liste une section qui n'est visible
   * qu'ouverte (tiroir panier, apercu rapide) doit l'ouvrir. Sinon le marchand
   * la selectionne, ne voit rien bouger, et ne peut pas juger ses reglages.
   */
  document.addEventListener('shopify:section:select', (e) => {
    if (e.target.querySelector('[data-mini-cart]')) Cart.open();
    if (e.target.querySelector('[data-quick-view]')) QuickView.openEmpty();
  });

  /**
   * Editeur de theme : choisir un bloc doit le montrer. Un <details> ferme
   * (onglet de la fiche produit) s'ouvre, et un bloc pose dans un rail qui
   * defile (temoignages) est amene dans la vue. Les diaporamas qui changent de
   * diapositive ecoutent l'evenement eux-memes (sections/slideshow.liquid).
   */
  document.addEventListener('shopify:block:select', (e) => {
    if (!(e.target instanceof Element)) return;
    const reduit = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    e.target.scrollIntoView({ block: 'nearest', inline: 'start', behavior: e.detail?.load || reduit ? 'auto' : 'smooth' });
  });

  document.addEventListener('shopify:block:select', (e) => {
    if (!(e.target instanceof Element)) return;
    const details = e.target.matches('details') ? e.target : e.target.querySelector('details');
    if (details && !details.open) details.open = true;
  });

  document.addEventListener('shopify:section:deselect', (e) => {
    if (e.target.querySelector('[data-mini-cart]')) Cart.close();
    if (e.target.querySelector('[data-quick-view]')) QuickView.close();
  });
})();
