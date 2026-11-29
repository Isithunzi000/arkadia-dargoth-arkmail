# Plan wdrozenia poprawek ArkMail

Status: dokument roboczy, przygotowany 2026-11-29 dla wersji 1.30.26,
uzupelniony 2026-11-30 o lamane naglowki oraz UDW.
Ma zachowac wyniki analizy niezaleznie od historii czatu. Usunac ten dokument
i jego test kontrolny po wykonaniu, zweryfikowaniu oraz wydaniu wszystkich
opisanych ponizej poprawek.

## Zasady wykonania

- Nie implementowac kolejnych punktow bez polecenia uzytkownika.
- Kazda zmiana zachowania zaczyna sie od lokalnego, czerwonego testu na
  starym kodzie. Test i poprawka trafiaja do jednego commita.
- Zakres testow ma odpowiadac zmianie. Przy zmianie wylacznie dokumentacji
  uruchamiac tylko testy bezposrednio zwiazane z ta trescia oraz kontrole
  higieny repozytorium, a nie pelny zestaw projektu.
- Przy zmianach kodu produkcyjnego nadal obowiazuje pelny zestaw przed
  scaleniem zgodnie z docs/ZASADY.md. Pelnych macierzy E2E nie uruchamiac
  lokalnie.
- Nie umieszczac w repozytorium nazw postaci, tresci prywatnych listow,
  tokenow ani innych danych wrazliwych.
- Publikacja w katalogu pluginow i inne dzialania w uslugach zewnetrznych
  wymagaja osobnego polecenia. GitHub Release nalezy do prac nad wydaniem.

## 1. Filtry

### Diagnoza

Reczny przycisk czyszczenia dziala, poniewaz czysci wspolny `searchDraft`
i wywoluje `onClearSearch()`. Zmiana skrzynki wykonuje obecnie tylko
`store.setActiveBox(box)` oraz `handlers.onRefreshBox(box)`. Nie konczy
wyszukiwania i nie czysci pol.

Jeden `searchDraft` w `src/arkmail/ui/render.ts` jest wspoldzielony przez
wszystkie skrzynki. Dlatego po zmianie skrzynki formularz moze pokazywac
stare wartosci. Banner zalezy natomiast od zgodnosci `state.search.box` ze
`state.activeBox`, wiec banner i przycisk czyszczenia starego wyszukiwania
moga zniknac mimo pozostawienia jego pol.

Problem obejmuje rowniez lokalne stany podwidokow: `deletionDraft`,
`archFilter`, `contactView.filter`, `contactView.sort`, `bookFilter` oraz
`groupFilter`. Trzeba rozroznic swiadoma zmiane skrzynki, zakladki lub
podwidoku od zwyklego ponownego renderowania.

Usuwanie ma dodatkowy defekt. `setDeletionBox()` resetuje wynik, zaznaczenie,
komunikat i uzbrojenie, ale zachowuje `filters`. Nastepnie `fireSearch()`
ponownie uzywa starego `deletionDraft`. Stary filtr moze wiec nie tylko
pozostac widoczny, lecz takze zostac automatycznie zastosowany do nowej
skrzynki.

Wyszukiwanie listow nie ma tez ochrony UI przed pozna odpowiedzia, ktora
istnieje juz dla Usuwania przez `deletion.revision`. Odpowiedz rozpoczeta
przed zmiana kontekstu nie moze odtworzyc starego widoku. Nadal trzeba
poprawnie zaksiegowac kontekst listingu i ewentualne dane archiwum.

### Wymagane zachowanie po poprawce

- Zmiana skrzynki czysci pola, konczy stary tryb wyszukiwania i przywraca
  pelny, niefiltrowany widok nowej skrzynki.
- Zmiana zakladki lub podwidoku czysci filtry wlasciwe dla opuszczanego
  kontekstu; powrot nie pokazuje starych wartosci.
- Dla nowej skrzynki wykonywane jest dokladnie jedno pelne odswiezenie bez
  starego zapytania.
- Usuwanie startuje w nowej skrzynce z pustym zapytaniem i nie ponawia
  poprzedniego filtra.
- Pozna odpowiedz nie zmienia UI nowego kontekstu.
- Zwykly rerender w tym samym kontekscie zachowuje wpisywany draft.
- Otwarcie listu w wynikach wyszukiwania zachowuje dotychczasowy kontrakt
  i nie powoduje niepozadanego odswiezenia wynikow.

### Testy do napisania przed implementacja

- Zmiana skrzynki z aktywnym wyszukiwaniem oraz z samym niewyslanym draftem.
- Wyjscie z zakladki i powrot do niej z wczesniej wpisanymi filtrami.
- Wyczyszczenie `state.search` i odpowiedniego schowka `stashedViews`.
- Jedno pelne odswiezenie nowej skrzynki i brak komendy ze starym filtrem.
- Reset Usuwania oraz jedno wyszukiwanie z pustym zapytaniem.
- Pozna odpowiedz nie odtwarza starego UI, ale nie psuje kontekstu numeracji.
- Draft przetrwa zwykly rerender, a odczyt listu w wynikach nie zmienia
  istniejacego zachowania.

## 2. Diagnostyka

### Diagnoza i zakres usuniecia

Do usuniecia sa trzy niezalezne mechanizmy, nie tylko przycisk `Diag`:

1. Glowny `DiagnosticsLog`: rejestr zdarzen, kontrolka UI, snapshoty,
   renderowanie tekstu i instrumentacja handlerow.
2. Rejestr pobierania archiwum: `ArchiveDownloadDiagnostic`,
   `makeArchiveDownloadDiagnostic()`, `recordArchiveDownloadDiagnostic()`,
   `readArchiveDownloadDiagnostics()` i `clearArchiveDownloadDiagnostics()`.
3. Rejestr pauz i anulowan: `WaitDiagnostic`, `readWaitDiagnostics()`,
   `clearWaitDiagnostics()` oraz zapis zdarzen w `recordWait()` i
   `waitOrCancel()`.

Calkowicie przeznaczone do usuniecia sa moduly:

- `src/arkmail/core/diagnostics.ts`;
- `src/arkmail/ui/diagnostics.ts`;
- `src/arkmail/ui/handlerDiagnostics.ts`.

Instrumentacje trzeba usunac takze z:

- `src/arkmail/adapters/dargothTransport.ts`;
- `src/arkmail/core/archiveDownload.ts`;
- `src/arkmail/core/session/editor.ts`;
- `src/arkmail/core/session/importer.ts`;
- `src/arkmail/core/session/mailbox.ts`;
- `src/arkmail/core/session/pager.ts`;
- `src/arkmail/core/timing.ts`;
- `src/arkmail/index.ts`;
- `src/arkmail/ui/render.ts`.

Diagnostyka znajduje sie rowniez w stabilnym ZIP 1.30.26. Konieczna jest
wiec nowa paczka po usunieciu mechanizmow ze zrodla. Nie wykryto dodatkowych
kanalow `console.*`, globalnych obiektow debugujacych, telemetrii ani
wysylania rejestrow do sieci. Rejestry dzialaja w RAM, ale mimo to maja
zostac usuniete.

### Elementy funkcjonalne, ktorych nie wolno usunac

- `ArchiveDownloadOutcome` i `FetchBodyResult`;
- kategorie wynikow sterujace podsumowaniami i pobieraniem;
- anulowanie, flagi anulowania i sprzatanie timerow;
- `DownloadEta` oraz pomiary czasu potrzebne do ETA;
- wlasciwe komunikaty bledow i zachowanie transportu, echa oraz gagowania.

### Zaleznosci testowe

Bezposrednie zaleznosci wystepuja w:

- `tests/diagnostics.test.ts`;
- `tests/downloadBreaker.test.ts`;
- `tests/downloadDenseDay.test.ts`;
- `tests/downloadDurableWrite.test.ts`;
- `tests/downloadOutcomes.test.ts`;
- `tests/downloadProgress.test.ts`;
- `tests/sessionIdentity.test.ts`;
- `tests/timing.test.ts`.

Przed usunieciem rejestrow trzeba oddzielic testy zachowania od odczytu
diagnostyki. Nalezy zachowac dowody liczby i kolejnosci komend, zatrzymania
po anulowaniu lub reconnectcie, trwalego zapisu, podsumowan, czyszczenia
timerow oraz braku zapisu obcej tresci. `diagnostics.test.ts` moze zniknac
z mechanizmem, ale nie wolno utracic pokrycia funkcjonalnego.

Po usunieciu dodac statyczny test braku kontrolki, rejestrow i instrumentacji
w `src` oraz w stabilnym ZIP. Najpierw ma on przejsc lokalnie jako czerwony
na obecnym kodzie.

## 3. Edytor i protokol

Pelna pomoc `~?` / `~h` zostala zapisana w `docs/PROTOCOL.md`. Obejmuje
`**`, `~q`, `~l`, `~L`, `~s`, `~a`, `~i`, `~c`, `~d`, `~n`, `~p`, `~dw`,
`~udw` oraz `!<komenda>`. Dokument zaznacza, ze ArkMail nie automatyzuje
obecnie wszystkich tych komend.

### 3.1 Porzucenie pustego edytora

Przekazany protokol potwierdza rowniez pusta odpowiedz:

```text
Zaniechane. Brak tekstu.
```

`src/arkmail/core/session/editor.ts` rozpoznaje obecnie wylacznie dokladne
`Zaniechane.`. Nowy wariant nie konczy od razu operacji jako `zaniechany`.
Przy pozniejszym timeoutcie istnieje ryzyko wejscia w sciezke kontrolowanego
`~q`, mimo ze edytor mogl juz zostac zamkniety.

Przed poprawka trzeba dodac lokalne testy, ktore na starym kodzie wykaza:

- brak natychmiastowego wyniku `zaniechany` dla `Zaniechane. Brak tekstu.`;
- ten sam wynik po wczesniejszym `Imie dodane do listy UDW.` i powtorzonym
  numerze wiersza, bez traktowania potwierdzenia UDW jako wysylki lub tresci;
- ryzyko timeoutu i ogolnego bledu zamiast poprawnego zamkniecia;
- brak gwarancji, ze nie zostanie wyslane dodatkowe `~q`;
- brak zamkniecia nowego wariantu rowniez po wczesniejszym wlasnym timeoutcie;
- brak zdjecia zajetosci i zamkniecia modala przez handler UI.

Po poprawce wszystkie te przypadki maja konczyc sie spokojnym porzuceniem,
bez dodatkowej komendy i bez bledu dla uzytkownika.

### 3.2 Lamane naglowki listu

#### Diagnoza i porownanie

Problem dotyczy naglowkow odczytywanego listu, a nie zawijania tresci w
`letterRender` ani zawijanego wiersza listingu. Serwer moze przeniesc dalsza
czesc `Temat`, `Do`, `DW` albo `UDW` do kolejnej linii zaczynajacej sie
co najmniej dwoma bialymi znakami.

Delwing ma w `src/client/scripts/poczta.ts` stan `lastHeaderField` oraz
`letterContinuationPattern = /^\s{2,}(.+)$/`. Kontynuacje `Od`, `Temat`,
`Do` i `DW` przycina i dokleja z jedna spacja. Test E2E potwierdza lamane
`Do` wraz z pozniejszym uzyciem pelnej listy odbiorcow w odpowiedzi
wszystkim. Dla lamanego `Temat` i `DW` obsluga wynika z kodu, ale w
sprawdzonych testach nie ma osobnych przypadkow. Delwing nie ma wzorca
odczytu `UDW`; taka linia moze zostac pominieta, a jej kontynuacja moze
zostac blednie doklejona do wczesniejszego `Do` albo `DW`. Tego zachowania
nie wolno przenosic do ArkMaila.

ArkMail rozpoznaje jednoliniowe `DW` i `UDW` wspolnym wzorcem w
`parseLetterHeaderLine()` i blednie zapisuje oba jako `dw`, a nastepnie `cc`.
Ten sam kontrakt powtarzaja `LetterContent`, `ArchiveHeaders`, szczegoly UI,
eksport i odpowiedzi. Istniejace testy utrwalaja wiec niepoprawne scalenie,
zamiast chronic wlasciwe rozroznienie. Dodatkowo `PagerSession` w
`src/arkmail/core/session/pager.ts` nie przechowuje ostatniego naglowka.
Przed `Data` kazda niepasujaca linia jest pomijana, wiec kontynuacja nie
trafia ani do naglowka, ani do tresci. Odczyt moze zakonczyc sie bez bledu
z niepelnymi danymi, ktore nastepnie zasila archiwum, odpowiedzi i eksport.
Sprawdzone testy nie zawieraja wcietych kontynuacji naglowkow.

`docs/PROTOCOL.md` opisuje rowniez widok naglowka zalezny od kopii. Widok
nadawcy zawiera `Od`, `Do`, `DW` i `UDW`. Widok odbiorcy z `Do` albo `DW`
zawiera `Od`, `Do` i `DW`, bez `UDW`. Odbiorca UDW widzi `Od`, `Do` i `DW`;
serwer pokazuje go w DW obok zwyklych odbiorcow DW, ale nie pokazuje pola
`UDW`. Oznacza to, ze rozdzielenie pol jest wymagane tam, gdzie serwer je
przekazal. Z kopii odbiorcy nie wolno rekonstruowac pierwotnego UDW.

#### Docelowy zakres poprawki

- `LetterHeaderField` ma rozrozniac `dw` i `udw`. Osobne wzorce parsera maja
  odwzorowywac `DW -> dw/cc` oraz `UDW -> udw/bcc`. UDW nie moze zasilic pola dw/cc.
- `LetterContent` otrzymuje `bcc: string | null`. `PagerSession` zapisuje `DW`
  w `cc`, a `UDW` w `bcc`; pusty `Do` i brak `UDW` pozostaja prawidlowymi
  danymi. Nie zmieniac stabilnych identyfikatorow archiwum ani pola `party`
  pochodzacego z listingu.
- `PagerSession` ma sledzic ostatni rozpoznany naglowek wyspecjalizowanym
  stanem, analogicznym funkcjonalnie do `lastHeaderField`, bez kopiowania
  luki Delwinga przy UDW.
- Kontynuacje rozpoznawac tylko przed zakonczeniem naglowkow przez `Data`
  i tylko dla `od`, `temat`, `do`, `dw` oraz `udw`. Kontynuacja UDW trafia
  wylacznie do `bcc`; nigdy do `to` ani `cc`. Kontynuacja DW trafia wylacznie
  do `cc`.
- Kontynuacja jest dopuszczalna bezposrednio po obslugiwanym naglowku albo
  po jego wczesniejszej kontynuacji. Inna niepasujaca linia konczy ten
  kontekst zamiast przypisywac pozniejsze dane do ostatniego znanego pola.
- Kazdy fragment kontynuacji przycinac zewnetrznie i dolaczac jedna spacja.
  Nie zostawiac spacji poczatkowej przy pustym `Do`, nie zmieniac przecinkow,
  spojnikow, kolejnosci, powtorzen ani wielkosci liter i nie deduplikowac
  odbiorcow.
- `Data` nadal konczy naglowki. Wciete linie tresci po dacie maja trafiac do
  `body` bez zmian; nie wolno sklejac daty ani filtrowac wcietej tresci.
- Ten widok nadawcy zachowuje trzy osobne listy: `to`, `cc` i `bcc`. Ten
  widok odbiorcy zapisuje dokladnie to, co zwrocil serwer. Gdy odbiorca UDW
  widzi siebie jako `DW`, ArkMail pozostawia go w `cc`, ustawia `bcc` jako
  brak naglowka i nie probuje odzyskac pierwotnej klasyfikacji.
- `ArchiveHeaders` otrzymuje `bcc?: string | null`. Przy nowym pelnym odczycie
  `null` oznacza potwierdzony brak naglowka UDW w tej kopii, a napis jego
  obecnosc. Brak wlasciwosci w starym rekordzie oznacza dane nieznane, nie
  brak UDW.
  `archiveLetterContent()`, walidacja zapisu, ponowne otwarcie, szczegoly UI
  i eksport TXT maja zachowywac te trzy stany.
- Nie wykonywac automatycznej migracji starych scalonych rekordow. Nie da sie
  wiarygodnie ustalic, ktora czesc starego `cc` powstala z `DW`, a ktora z
  `UDW`. Nie kasowac takich danych i nie przepisywac braku `bcc` jako
  potwierdzonego `null`; nowe pelne odczyty maja juz zapisywac pola osobno.
- Eksport i szczegoly maja pokazywac `UDW` jako osobna etykiete wylacznie dla
  rzeczywiscie odczytanego `bcc`. Lokalne wyszukiwanie, kontakty pochodne i
  nazwy plikow, ktore dotychczas widzialy UDW przez scalone `cc`, maja objac
  rowniez `bcc`, ale bez przedstawiania go jako DW.
- `ReplyAllPrefill` i `composeDraft` maja przenosic UDW do osobnego `udw`.
  Zakres `Tylko DW` korzysta wylacznie z `cc`, nigdy z `bcc`; `Tylko DO`
  pozostaje bez zmian. Odpowiedz wszystkim z kopii nadawcy zachowuje UDW jako
  UDW, bez przenoszenia go do adresata ani DW. Nie wolno promowac samych
  odbiorcow UDW do innego pola tylko po to, aby uzyskac niepusty prefill.
- W kopii odbiorcy nie ma `bcc`, wiec odpowiedzi korzystaja tylko z widocznych
  pol. Istniejace pomijanie aktualnej postaci nadal obowiazuje; jesli serwer
  pokazal odbiorce UDW tylko jego wlasne `DW`, zakres `Tylko DW` ma zakonczyc
  sie istniejacym pustym wynikiem, a nie proba rekonstrukcji odbiorcow.
- Nie zmieniac parsera listingu ani zawijania tresci. Nie przenosic do modelu
  zalozen z innych programow pocztowych; jedynym zrodlem jest widok Arkadii.

#### Testy do napisania przed implementacja

1. Parser i pelny odczyt rozdzielaja jednoliniowe `Do`, `DW` i `UDW` na `to`,
   `cc` i `bcc`. Zadna kombinacja nie zapisuje UDW w `cc` ani DW w `bcc`.
2. Cztery przypadki perspektyw: nadawca, odbiorca `Do`, odbiorca `DW` i
   odbiorca UDW. Ostatni ma siebie w `cc`, brak `bcc` i brak informacji o
   pozostalych ukrytych odbiorcach; plugin nie rekonstruuje UDW.
3. Osobno lamane `Temat`, `Do`, `DW` i `UDW`, kazde z jedna oraz z kilkoma
   kontynuacjami; wynik ma zawierac wszystkie fragmenty w kolejnosci i byc
   polaczony dokladnie jedna spacja. Kontynuacja UDW trafia tylko do `bcc`.
4. Puste `Do` z kontynuacja bez spacji poczatkowej oraz wielolinijkowe `Do`
   z przecinkami i spojnikiem bez lokalnej normalizacji lub deduplikacji.
5. Regresja jednoliniowych `Od`, `Temat`, `Do` i `DW`: ich dotychczasowe
   wartosci pozostaja identyczne, a brak UDW daje `bcc=null` przy nowym
   pelnym odczycie.
6. Nieznana linia przed `Data` przerywa kontekst kontynuacji. Linia przed
   pierwszym obslugiwanym naglowkiem nie moze utworzyc ani zmienic wartosci.
7. `Data` zamyka naglowki, a wciete i puste linie body pozostaja bajtowo w
   tresci, rowniez gdy wygladaja jak kontynuacja.
8. Archiwum zachowuje `bcc` przy zapisie, ponownym otwarciu, filtrowaniu,
   kontaktach i eksporcie. Osobno sprawdzic `bcc` jako napis, `null` oraz
   wlasciwosc nieobecna w starym rekordzie; starych scalonych rekordow nie
   wolno automatycznie rozdzielac.
9. Szczegoly UI i TXT pokazuja osobno `DW` i `UDW`. Lamane wartosci zachowuja
   sie po ponownym otwarciu i eksporcie, bez zmiany etykiet lub kolejnosci.
10. Odpowiedzi: `Tylko DO` uzywa glownych adresatow, `Tylko DW` wylacznie `cc`,
    a odpowiedz wszystkim przenosi `bcc` do `udw`. Odbiorca UDW z wlasnym
    `cc` i pomijaniem aktualnej postaci daje istniejacy pusty wynik. Samo
    `bcc` nigdy nie jest promowane do `adresat` ani `dw`.
11. Testy integracyjne obejmuja kopie nadawcy i odbiorcy, ale nie dopisuja
    niewidocznych pol. Uzywaja wylacznie syntetycznych nazw i tresci.
12. Kazdy nowy test najpierw ma zakonczyc sie czerwienia na starym kodzie.
    Dopiero potem test i poprawka trafiaja do jednego commita.

### 3.3 UDW przy tworzeniu listu

#### Potwierdzony protokol i braki

`~udw` jest potwierdzone w protokole, ale `ComposeInput` i `EditorSession`
nie implementuja UDW. Formularz, `ComposeValidationInput`, `composeDraft`,
walidacja, advisory i handler rowniez nie maja tego pola. Zanonimizowane
zapisy konsoli dokumentuja dwa warianty odpowiedzi: `Imie dodane do listy
UDW.` dla jednego argumentu oraz `Imiona dodane do listy UDW.` dla wielu
argumentow. Jedna komenda `~udw` moze zawierac wielu odbiorcow rozdzielonych
przecinkami, z dodatkowymi spacjami i roznica wielkosci liter. Potwierdzenie
i powrot do tego samego numeru wiersza nie oznaczaja tresci, wysylki ani
zamkniecia edytora. Dopiero kolejny wpis tworzy nastepny numerowany wiersz.

Po wpisaniu tresci i `**` odpowiedz `List jest gotowy do wyslania.`
potwierdzila zapis listu z UDW w niewyslanych, nie fizyczna wysylke ani
doreczenie. Jednoliniowy naglowek szczegolow listu pokazal wielu odbiorcow
UDW z przecinkami i koncowym ` i `, zachowana kolejnosc roznych osob oraz
mozliwosc pustego `Do`. Serwer deduplikuje powtorzenia w obrebie UDW
niezaleznie od wielkosci liter, ale nie miedzy `Do`, `DW` i `UDW`; ta sama
osoba moze pozostac w DW i UDW. Odpowiedz w liczbie mnogiej wystapila takze
wtedy, gdy po deduplikacji zostal jeden unikalny wpis, wiec nie wolno wyliczac
z niej liczby zapisanych osob. Samo UDW bez tresci nadal pozwala porzucic
edytor przez `~q` z odpowiedzia `Zaniechane. Brak tekstu.`.

Nadal nie wiadomo, jak serwer odpowiada przy blednym imieniu UDW, wielu
osobnych komendach `~udw` w jednym edytorze, nazwach wielowyrazowych, liscie
rozdzielonej wylacznie spacjami ani po przekroczeniu ewentualnego limitu
odbiorcow. Nie potwierdzono klas GMCP nowych odpowiedzi, analogicznych
komunikatow dla `~dw`, rzeczywistej wysylki lub doreczenia przez zwierze oraz
lamanych naglowkow UDW. Nie wolno wymyslac tych odpowiedzi ani przenosic
zalozen z poczatkowego etapu adresata na edytor z otwarta trescia. Pomoc nie
opisuje tez promptow i odpowiedzi podtrybow `~a`, `~i` oraz `~p`, wiec
pozostaja one poza zakresem.

#### Decyzja projektowa

- Dodac opcjonalne `UDW` do formularza, `ComposeValidationInput`,
  `composeDraft`, czyszczenia szkicu, podpowiedzi, walidacji i advisory.
  Pole ma uzywac tych samych lokalnych regul znakow, separatorow i grup co DW,
  ale pozostawac niezalezne od `adresat` i `dw`. Ta decyzja interfejsu nie
  jest twierdzeniem, ze serwer potwierdzil juz nazwy wielowyrazowe w UDW.
- Handler najpierw rozwinie dokladna, niekolidujaca lokalna grupe przez
  istniejace `expandLocalGroup()`. Nastepnie zachowa wynik jako jedna
  surowa wartosc UDW: kolejnosc, powtorzenia, wielkosc liter i separatory maja
  pozostac bez zmian. Deduplikacje wykonuje serwer; plugin nie moze jej
  wykonywac lokalnie ani wnioskowac wyniku na podstawie odpowiedzi.
- `unknownRecipients()` ma objac rowniez UDW. `splitRecipients()` i
  `knownRecipientNames()` pozostaja narzedziami advisory, w tym ochrona
  znanych nazw wielowyrazowych przed blednym podzialem. Ostrzezenie nadal
  tylko informuje i nie blokuje wysylki. Alias kolidujacy z grupa nadal
  wygrywa z rozwinieciem grupy.
- Do `EditorSession` przekazac `udw?: string`, nie liste odbiorcow. Zasada
  brzmi: nie dzielic pola UDW na osobne komendy i nie uzywac `split(/\s+/)`
  ani `splitRecipients()` do rzeczywistej wysylki. Surowe `adresat` i `dw`
  zachowuja dotychczasowy kontrakt.
- Po potwierdzeniu gotowosci edytora, a przed pierwsza linia tresci, wyslac
  co najwyzej jedna komende `~udw <pelna-wartosc>`. Poczekac na jedna
  odpowiedz dokladnie zgodna z `Imie dodane do listy UDW.` albo `Imiona
  dodane do listy UDW.`. Potwierdzenie i powrot tego samego numeru wiersza
  nie oznaczaja tresci, wysylki ani zamkniecia edytora.
- Tresc i `**` wyslac dopiero po jednym potwierdzeniu UDW. Tresc
  nie moze wyprzedzic potwierdzenia UDW. Puste UDW nie wysyla zadnej komendy
  i pozostawia dotychczasowa sekwencje adresat/temat/DW/tresc bez zmian.
- Brak potwierdzenia, nieznana odpowiedz lub rozpoznany blad maja zatrzymac
  transakcje przed trescia i `**`. Szkic z UDW zostaje w formularzu, nie
  wolno pokazac sukcesu ani wyczyscic pol. Nie wysylac `~q` w ciemno;
  kontrolowane zamkniecie jest dopuszczalne tylko przy potwierdzonym
  otwarciu edytora i zgodnie z zasadami bezpiecznego timeoutu.
- Implementacja ma byc fail-closed dla nieznanych odpowiedzi: zatrzymanie
  przed trescia jest wazniejsze niz zgadniete zamkniecie edytora. Nie
  dokumentowac nieznanego bledu jako potwierdzonego zachowania serwera.
- Pole formularza UDW dotyczy tworzenia listu i odpowiedzi przygotowywanych
  z kopii nadawcy. Odczyt, rozdzielenie `cc`/`bcc`, perspektywy kopii,
  `ReplyAllPrefill`, archiwum i eksport realizuje sekcja 3.2. Zadna sciezka
  nie moze scalac UDW z DW ani rekonstruowac niewidocznych odbiorcow.

#### Testy do napisania przed implementacja

1. Formularz zawiera `UDW (opcjonalnie)` z podpowiedziami jak DW. Draft
   przetrwa zwykly rerender, a `Wyczysc pola listu`, `writeTo()` oraz sukces
   wysylki czyszcza rowniez UDW.
2. Walidacja formularza i handlera przyjmuje poprawne separatory, odrzuca
   zakazane znaki i wolny spojnik `i`, a puste UDW jest dozwolone.
3. Rozwiniecie grupy, konflikt grupy z aliasem, advisory nieznanych osob oraz
   znane nazwy wielowyrazowe obejmuja UDW bez zmiany `adresat` i `dw`.
4. Po ewentualnym rozwinieciu grupy surowa wartosc UDW zachowuje kolejnosc,
   powtorzenia, wielkosc liter, mieszane separatory i dodatkowe spacje.
   Advisory moze tokenizowac kopie, ale wartosc przekazana do edytora pozostaje
   jednym napisem i nie podlega lokalnej deduplikacji.
5. Dla zera, jednego i wielu odbiorcow UDW komendy sa wysylane sekwencyjnie:
   `napisz list`, potwierdzone etapy naglowkow, gotowosc edytora, co najwyzej
   jedno `~udw <pelna-wartosc>`, jedno potwierdzenie, dopiero potem tresc i
   `**`. Wielu odbiorcow nigdy nie powoduje kilku komend `~udw`.
6. Osobno sprawdzic dokladne potwierdzenia w liczbie pojedynczej i mnogiej,
   w tym odpowiedz mnoga po powtorzeniach redukowanych przez serwer do jednego
   wpisu. Brak potwierdzenia oznacza zero linii tresci i zero `**`; powtorzony
   numer wiersza nie przesuwa licznika tresci i nie konczy operacji wynikiem
   `wyslany` albo `gotowy`.
7. Puste UDW pozostawia wszystkie obecne komendy i ich kolejnosc identyczne.
   Timeout, anulowanie i nieznana odpowiedz nie wyciekaja trescia do gry ani
   nie wysylaja nieuzasadnionego `~q`.
8. `Zaniechane. Brak tekstu.` po wczesniejszym potwierdzeniu UDW korzysta z
   poprawki z sekcji 3.1 i konczy sie spokojnym porzuceniem.
9. Blad lub niepewny wynik zachowuje caly szkic z UDW i pozwala ponowic bez
   duplikowania starej sesji; dopiero wynik `wyslany` albo `gotowy` czysci
   formularz i uruchamia dotychczasowe odswiezenia.
10. Testy uzywaja wylacznie syntetycznych nazw i mockowanego transportu.
    Nie wysylac probnych listow ani polecen do gry bez osobnej zgody.

## 4. Lokalne usuwanie jednego aliasu

### Ocena i rekomendacja

Funkcja uzupelnia istniejace czyszczenie calego lustra i nie wymaga zmiany
modelu danych. Rekomendowany jest widoczny przycisk `Usun` przy kazdym
aliasie, zabezpieczony wspolnym `guardDeleteButton`. Operacja ma usunac
wylacznie jeden wpis z lokalnego `importedAliases`. Nie wolno jej laczyc z
edycja aliasow w grze ani z usuwaniem imion, grup, listow lub archiwum.

Nie sa potrzebne: migracja magazynu, nowy format eksportu, lista tombstone,
modal, operacja asynchroniczna, `runExclusive`, blokada busy ani nowa komenda
transportowa. Ponowny import ma nadal podmieniac cale lustro pelnym stanem z
gry, wiec moze przywrocic lokalnie usuniety alias, jesli nadal istnieje na
serwerze. Jest to swiadomy i pozadany skutek pracy na lustrze, bez listy
tombstone.

### Istniejacy model danych

- `ImportedAlias` zawiera `name` oraz `targets`; lista jest trzymana pod
  `ALIASES_KEY` i zapisywana przez `saveImportedAliases()`.
- Trwala ksiazka imion jest osobno pod `PEOPLE_KEY`, a grupy pod `GROUPS_KEY`.
  Import aliasow dopisuje ich odbiorcow do `people` przez `unionPeople()`.
- Eksport i import JSON ksiazki nie obejmuje aliasow i nie powinien sie
  zmieniac.
- `cleanAliases()` deduplikuje nazwy dokladnie, a nie bez wielkosci liter.
  Usuwanie musi wiec filtrowac dokladnie `alias.name` przechwycone z wybranego
  wiersza. Nie wolno dopasowywac nazwy case-insensitive ani odczytywac jej z
  tekstu przycisku, bo mogloby usunac wiecej niz jeden wpis.
- `setImportedAliases()` jest wystarczajaca, synchroniczna aktualizacja stanu.
  Nie ma potrzeby dodawac rewizji ani osobnego mechanizmu kolejki.

### Docelowy handler i zakres mutacji

Naturalny kontrakt UI to `onDeleteAlias?(name: string): void`. Handler w
`src/arkmail/index.ts` powinien:

1. Odfiltrowac z `ui.state.importedAliases` dokladnie przekazana nazwe.
2. Jesli liczba wpisow sie nie zmienila, zakonczyc jako no-op: bez zapisu, bez
   komunikatu sukcesu i bez udawania usuniecia nieistniejacego aliasu.
3. Zapisac nowa liste przez `saveImportedAliases()` i ustawic ja przez
   `setImportedAliases()`.
4. Wywolac `rebuildContacts()` i pokazac komunikat wyraznie rozrozniajacy
   usuniecie lokalne od usuniecia w grze oraz potwierdzajacy zachowanie imion.

Pozostale aliasy zachowuja kolejnosc i swoich odbiorcow. Nie wolno wywolywac
`savePeople()`, `saveGroups()`, `onClearAddressBook`, importera ani transportu.
Istniejace `onClearAliases` pozostaje osobna operacja i ma nadal czyscic cale
lustro. Format magazynu, eksport, archiwum i `contactsFromArchiveWithAliases`
nie wymagaja zmian.

### Imiona, kontakty pochodne, podpowiedzi i grupy

Trwale `people` i grupy pozostaja identyczne. Kazde imie dopisane wczesniej z
aliasu nadal istnieje w ksiazce adresowej i w `personSource()`, niezaleznie od
pozniejszego usuniecia aliasu.

`rebuildContacts()` jest konieczne, mimo ze `people` sie nie zmienia. Bez
niego stary `mailAlias` i zrodlo `alias` moglyby pozostac w pochodnym stanie.
Po przeliczeniu:

- wspolny odbiorca dwoch aliasow zachowuje powiazanie z pozostalym aliasem;
- odbiorca obecny w korespondencji zachowuje kontakt i liczniki, ale traci
  powiazanie z usunietym aliasem;
- kontakt istniejacy wylacznie jako pochodna usuwanego aliasu znika z
  wyliczanej listy `contacts`, lecz jego imie nadal pozostaje w `people`, w
  ksiazce adresowej i w podpowiedziach adresatow.

To ostatnie zachowanie jest zgodne z obecnym kontraktem kontaktow: lista jest
wyliczana z korespondencji i aktualnych aliasow, a nie z calej ksiazki imion.
Nie nalezy doklejac `people` do `contacts` tylko dla tej funkcji, bo zmieniloby
to wczesniejsza decyzje o zakresie kontaktow i rozszerzyloby znacznie cala
zmiane. Wymaganie zachowania imion jest zapewnione przez nietkniety `people`;
znikniecie wylacznie pochodnego wiersza nie jest usunieciem imienia.

Po aktualizacji `importedAliases` i przeliczeniu kontaktow usuniety alias
znika rowniez jako token podpowiedzi. Imiona jego odbiorcow pozostaja. Konflikt
nazwy grupy z aliasem jest cecha wyliczana przez `groupAliasConflict()`, wiec
usuniecie konfliktowego aliasu moze ponownie udostepnic niepusta grupe w
podpowiedziach bez modyfikowania samej grupy.

### Przycisk i responsywnosc

- Kazdy wiersz ma miec widoczny `Usun`, obok istniejacego `Napisz`, z atrybutem
  `data-alias-delete` jednoznacznie powiazanym z nazwa aliasu.
- Klasy: `popup-btn popup-btn--control popup-btn--danger popup-btn--ghost`.
  Nie dodawac wlasnych kolorow ani stalej szerokosci. Stan uzbrojenia ma
  wykorzystywac istniejacy selektor `[data-armed="1"]` i zmienne motywu.
- `title` i `aria-label` maja wskazywac alias oraz lokalny zakres operacji.
  Pierwszy klik tylko uzbraja, drugi przekazuje nazwe dokladnie raz. Wspolny
  guard zapewnia tez przywrocenie etykiety i timer; nie tworzyc osobnego modala.
- Rekomendowany jest maly kontener akcji dla `Napisz` i `Usun`: flex, zawijanie,
  odstep oparty na skali oraz naturalna szerokosc przyciskow. Na szerokim
  widoku tekst zajmuje dostepna przestrzen, a akcje pozostaja obok. Na waskim
  tekst moze zajac caly wiersz, a przyciski maja zostac obok siebie, az do
  braku miejsca, zamiast rozciagac sie na cala szerokosc lub wychodzic poza
  panel.
- Obecna notatka `Aliasy edytujesz i usuwasz w grze.` oraz tooltip importu
  stana sie niepelne. Musza rozrozniac lokalne usuwanie lustra od edycji i
  usuwania w grze oraz informowac, ze ponowny import moze przywrocic wpis.

### Testy do napisania przed implementacja

Najpierw lokalny dowod czerwieni na starym kodzie, potem testy i implementacja
w jednym commicie. Bez uruchamiania lokalnej macierzy E2E.

1. `kontaktySections.test.ts`: kazdy alias ma `Usun` z klasami danger, wlasciwym
   `title` i `aria-label`; pierwszy klik nie wywoluje handlera, drugi przekazuje
   dokladna nazwe wybranego aliasu dokladnie raz.
2. Dwa wpisy o podobnych nazwach, rozniace sie wielkoscia liter: usuwany jest tylko
   dokladnie wybrany, a pozostale zachowuja kolejnosc i `targets`.
3. Handler integracyjny: zmienia sie wylacznie `ALIASES_KEY` i
   `importedAliases`; `people`, `PEOPLE_KEY`, grupy i `GROUPS_KEY` sa identyczne
   przed i po operacji.
4. Transport: zawartosc wyslanych komend przed i po usunieciu jest identyczna;
   operacja nie uzywa `runExclusive` i nie ustawia operacji sieciowej.
5. Podpowiedzi: usuniety alias znika jako token, a wszystkie jego imiona nadal
   podpowiadaja sie z `people`.
6. Kontakty pochodne: stare `mailAlias` i zrodlo `alias` znikaja; wspolny
   odbiorca dwoch aliasow zachowuje powiazanie z pozostalym aliasem.
7. Odbiorca obecny tylko w usuwanym aliasie znika z pochodnych `contacts`, ale
   pozostaje w `people`; odbiorca z korespondencji zachowuje kontakt i liczniki.
8. Trwalosc: ponowny odczyt magazynu lub nowa inicjalizacja nie przywraca
   usunietego wpisu. Pozostale aliasy odczytuja sie 1:1.
9. Ponowny import pelnego stanu z gry moze przywrocic alias istniejacy nadal na
   serwerze, bez duplikowania i bez usuwania imion z `people`.
10. Brakujaca nazwa jest no-op bez zapisu i bez falszywego komunikatu sukcesu.
11. `onClearAliases` nadal czysci cale lustro, a czyszczenie calej ksiazki
    zachowuje swoj szerszy, dotychczasowy zakres.
12. Konflikt grupy: usuniecie jedynego konfliktowego aliasu przywraca podpowiedz
    niepustej grupy bez zmiany jej nazwy i czlonkow.
13. `uiStage11.test.ts`: komunikaty i notatki jednoznacznie opisuja operacje
    lokalna, zachowanie imion, brak zmiany w grze i skutek ponownego importu.
14. `uiStyles.test.ts` i `responsiveScale.test.ts`: kontener akcji ma naturalna
    szerokosc, zawijanie i poprawne warianty wide/narrow. Po buildzie sprawdzic
    lokalnie `/fake` w obu motywach i przy zwiekszonej skali; same testy CSS nie
    sa dowodem rzeczywistego ukladu pikseli.

## 5. Plan wdrozenia

### Krok 1: poprawne porzucenie pustego edytora

- [ ] Dodac wskazane wyzej testy i sprawdzic ich czerwien lokalnie.
- [ ] Obslugiwac `Zaniechane. Brak tekstu.` jako zakonczenie `zaniechany`.
- [ ] Zachowac dotychczasowa obsluge dokladnego `Zaniechane.`.
- [ ] Uruchomic testy edytora, handlera UI i pelny zestaw wymagany dla kodu.
- [ ] Zapisac test i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 2: pelne i rozdzielone odczyty naglowkow

- [ ] Dodac wskazane wyzej testy kontynuacji, rozdzielenia DW/UDW i czterech
      perspektyw; sprawdzic ich czerwien lokalnie na starym kodzie.
- [ ] Dodac do `PagerSession` jednoznaczny stan ostatniego naglowka oraz
      sklejanie kontynuacji przed `Data`, z osobnymi polami `cc` i `bcc`.
- [ ] Rozszerzyc `LetterContent`, `ArchiveHeaders`, szczegoly UI i eksport o
      UDW bez scalania z DW; zachowac trzy stany `bcc` w archiwum.
- [ ] Rozszerzyc `ReplyAllPrefill` i wejscie `composeDraft` o osobne `udw`:
      `Tylko DW` uzywa tylko `cc`, a odpowiedz wszystkim zachowuje `bcc` jako
      `udw`, bez promowania go do innego pola.
- [ ] Sprawdzic kopie nadawcy i odbiorcow, brak rekonstrukcji UDW, brak
      automatycznej migracji starych scalonych rekordow, granice body oraz
      wplyw na archiwum, kontakty, wyszukiwanie, odpowiedzi i eksport.
- [ ] Uruchomic testy parsera, pagera, archiwum, kontaktow, odpowiedzi,
      eksportu, UI i pelny zestaw wymagany dla kodu.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 3: UDW przy tworzeniu listu

- [ ] Dodac wskazane wyzej testy formularza, walidacji, surowej wartosci UDW,
      transakcji edytora i handlera; sprawdzic ich czerwien lokalnie.
- [ ] Dodac niezalezne pole UDW do formularza, walidacji, advisory i handlera,
      wykorzystujac przygotowany `composeDraft`, bez zmiany dotychczasowego
      kontraktu `adresat` i `dw`.
- [ ] Przekazac do `EditorSession` jedna surowa wartosc UDW, wyslac co najwyzej
      jedno `~udw`, poczekac na odpowiedz w liczbie pojedynczej albo mnogiej
      i zatrzymywac niepotwierdzona transakcje przed trescia oraz `**`.
- [ ] Sprawdzic puste UDW jako pelna regresje obecnej sekwencji, zachowanie
      szkicu przy bledzie oraz bezpieczne timeouty i anulowanie.
- [ ] Uruchomic testy walidacji, odbiorcow, edytora, handlera, UI i pelny
      zestaw wymagany dla kodu. Nie wykonywac prob w grze bez osobnej zgody.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 4: reset filtrow i ochrona kontekstu

- [ ] Dodac testy zmiany skrzynki, zakladki, podwidoku i poznej odpowiedzi.
- [ ] Sprawdzic ich czerwien lokalnie na starym kodzie.
- [ ] Wprowadzic jednoznaczny reset swiadomej zmiany kontekstu, obejmujacy
      pola, stan wyszukiwania, schowki widokow oraz Usuwanie.
- [ ] Dodac ochrone przed zastosowaniem poznego wyniku wyszukiwania do nowego
      kontekstu bez utraty poprawnego kontekstu numeracji.
- [ ] Sprawdzic zachowanie draftu przy rerenderze i odczyt listu w wynikach.
- [ ] Uruchomic testy wyszukiwania, filtrow, Usuwania, UI oraz pelny zestaw.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 5: usuniecie diagnostyki

- [ ] Oddzielic testy funkcjonalne od odczytu rejestrow diagnostycznych.
- [ ] Dodac czerwony lokalnie test statyczny obecnosci diagnostyki w zrodle
      i stabilnym ZIP.
- [ ] Usunac trzy mechanizmy oraz wszystkie ich wywolania i kontrolki UI.
- [ ] Zachowac funkcjonalne typy, anulowanie, timery, ETA i podsumowania.
- [ ] Odbudowac paczke i sprawdzic brak diagnostyki rowniez w jej `index.ts`.
- [ ] Uruchomic testy transportu, sesji, pobierania, timingu i UI oraz pelny
      zestaw. Nastepnie potwierdzic CI i wykonac zdalne testy E2E wlasciwe
      dla zmienionego kodu, bez lokalnej macierzy.

### Krok 6: lokalne usuwanie jednego aliasu

- [ ] Dodac wskazane wyzej testy i sprawdzic ich czerwien lokalnie.
- [ ] Dodac `onDeleteAlias?(name: string)` oraz minimalny handler zmieniajacy
      wylacznie lokalna liste aliasow, z ochrona no-op.
- [ ] Dodac `Usun` pod wspolnym guardem, poprawic opisy i responsywny uklad
      akcji bez wlasnych kolorow i bez zmian na serwerze.
- [ ] Sprawdzic zachowanie `people`, grup, kontaktow pochodnych, podpowiedzi,
      trwalosci, ponownego importu i istniejacego czyszczenia wszystkich.
- [ ] Uruchomic testy aliasow, ksiazki, kontaktow, UI, stylow i pelny zestaw
      wymagany dla kodu. Nie uruchamiac lokalnej macierzy E2E.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 7: wydanie i zamkniecie dokumentu

- [ ] Ustalic kolejny numer semver na podstawie faktycznie wdrozonego zakresu.
- [ ] Zbudowac deterministyczna paczke i sprawdzic jej zawartosc oraz SHA-256.
- [ ] Opublikowac GitHub Release odpowiadajacy najnowszemu kodowi `main`.
- [ ] Zweryfikowac tag, asset, hash i zgodnosc wydania z `main`.
- [ ] Nie wykonywac zadnych dzialan w katalogu pluginow bez osobnego rozkazu.
- [ ] Po zakonczeniu wszystkich prac usunac ten roboczy dokument, jego test
      kontrolny oraz wyjatek jego nazwy w `tests/repo-hygiene.test.mjs`
      w tym samym commicie porzadkujacym.

## 6. Kryteria zakonczenia

Kazdy punkt uznaje sie za wykonany dopiero po sprawdzeniu zachowania testami,
przejsciu wymaganych kontroli i zapisaniu zmiany na `main`. Dla zmian kodu
wydanie jest czescia tej samej pracy. Dokumentu nie usuwac, dopoki pozostaje
jakikolwiek niewykonany element powyzszego zakresu.

Ostateczny stan ma spelniac wszystkie warunki:

- filtry sa czyszczone recznie oraz przy swiadomej zmianie kontekstu;
- stare drafty i pozne odpowiedzi nie zmieniaja nowego widoku;
- rerender i odczyt listu w wynikach zachowuja zamierzone dzialanie;
- w wersji stabilnej nie ma przycisku `Diag`, trzech rejestrow ani ich
  instrumentacji;
- pusty edytor konczy sie poprawnie dla obu potwierdzonych komunikatow;
- kopia nadawcy zachowuje osobno `Do`, `DW` i `UDW`, a kopia odbiorcy zawiera
  dokladnie pola zwrocone przez serwer; odbiorca UDW pozostaje DW do siebie,
  bez rekonstruowania niewidocznego UDW;
- `cc` i `bcc` sa rozdzielone w parserze, pagerze, archiwum, UI i eksporcie,
  a stare scalone rekordy nie sa automatycznie migrowane ani kasowane;
- `Tylko DW` nie korzysta z `bcc`, a odpowiedz wszystkim z kopii nadawcy
  przenosi UDW wylacznie do UDW;
- lamane `Temat`, `Do`, `DW` i `UDW` sa odczytywane w calosci, a ich pelne
  wartosci zachowuja sie w archiwum, odpowiedziach i eksporcie;
- jednoliniowe naglowki i wciete linie tresci pozostaja regresyjnie bez zmian;
- opcjonalne UDW jest dostepne przy tworzeniu listu, a co najwyzej jedna
  komenda zawierajaca pelna surowa wartosc pola ma jedno potwierdzenie przed
  wyslaniem tresci i `**`;
- niepotwierdzone UDW nie powoduje wyslania tresci, falszywego sukcesu ani
  utraty szkicu; puste UDW nie zmienia dotychczasowej transakcji;
- kazdy alias mozna usunac lokalnie osobnym przyciskiem z dwuklikiem, bez
  komendy do gry i bez zmiany aliasu na serwerze;
- usuniecie aliasu nie zmienia `people`, grup ani eksportu; kontakty pochodne
  i podpowiedzi sa przeliczane, a ponowny import zachowuje dotychczasowy sens;
- testy funkcjonalne nie zaleza od usuwanego mechanizmu diagnostycznego;
- paczka i GitHub Release odpowiadaja aktualnemu kodowi;
- roboczy dokument i jego test zostaly usuniete dopiero po wykonaniu calosci.
