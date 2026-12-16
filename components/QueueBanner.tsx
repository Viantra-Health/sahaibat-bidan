'use client';

// components/QueueBanner.tsx
//
// What is still on this device and has not reached the record.
//
// WHY THIS EXISTS
//
// The queue has always worked and has never been visible. End-to-end testing
// found three visits sitting on a device with status "failed" — two antenatal
// visits and a delivery, all refused by a database constraint on gestational
// age — while every screen in the app said nothing at all. The app had told
// her "Kunjungan tersimpan. Akan terkirim otomatis saat ada sinyal." and she
// had every reason to believe it.
//
// A midwife who does not know the gestational age records a visit, is told it
// is saved, and it never reaches the record. That is the one failure the whole
// offline design exists to prevent, and it was invisible.
//
// TWO STATES, NOT ONE
//
// Waiting is normal and needs no alarm: she has no signal, it will go when she
// does. REFUSED is not normal — the server looked at it and said no, another
// attempt changes nothing, and somebody has to do something. They are coloured
// and worded differently for that reason, and the refused count never hides.

import { useCallback, useEffect, useState } from 'react';
import {
  queueCounts, getRejectedVisits, retryRejectedVisits, discardRejectedVisit,
  confirmCandidate, rejectCandidate,
} from '@/lib/offlineStore';
import { syncPendingVisits } from '@/lib/syncClient';
import { useLang } from '@/lib/lang';

export default function QueueBanner() {
  const { lang } = useLang();
  const isEN = lang === 'en';
  const t = (id: string, en: string) => (isEN ? en : id);
  const [c, setC] = useState<{ waiting: number; rejected: number } | null>(null);
  /* WHICH mother, and WHY. The first version of this banner gave a count and
     one piece of advice — "re-record it with the gestational age filled in" —
     which was wrong for a stuck delivery that already had one. A banner that
     cannot say which record it means sends her looking through the register. */
  const [stuck, setStuck] = useState<Array<{
    localId: string; name: string; visitType: string; why: { id: string; en: string } | null;
    /* Who the server found by name, when it found somebody and will not link
       her silently. Present means this line is a QUESTION, not a dead end. */
    candidate: { memberId: string; name: string; ageLabel?: string | null; role?: string | null } | null;
  }>>([]);
  const [retrying, setRetrying] = useState(false);
  /* ── THE ONE SHE IS ARMED TO THROW AWAY ────────────────────────────────
     Discarding loses a clinical record that is on no other device, so it is
     never one tap. The first tap arms this; the second does it. No
     window.confirm: nothing else in this app uses one, and a native dialog on
     a phone in a village is a dialog that gets dismissed without being read. */
  const [arming, setArming] = useState<string | null>(null);
  const [discarded, setDiscarded] = useState<string | null>(null);
  /* What the last press actually achieved. Without this the button was a
     mystery: a tester pressed it, six refused visits stayed six, and there was
     nothing on screen to say whether it had run, done nothing, or failed. The
     count not moving is CORRECT when the refusal still stands -- it just has to
     say so, because silence reads as broken. */
  const [retryOutcome, setRetryOutcome] = useState<string | null>(null);

  /* Lifted out of the effect because the retry button needs it too. A local
     `read` inside the effect left the banner showing the old counts for
     fifteen seconds after she pressed it, which reads as nothing happening. */
  const read = useCallback(() => {
    queueCounts().then(setC).catch(() => {});
    getRejectedVisits().then((rows) => {
      /* ── THE FIELD NAMES WERE ALL WRONG ────────────────────────────────
         This read memberName, values.motherName and values.babyName. A
         QueuedVisit has none of them: the fields are `motherName` and
         `visitType`, both at the top level. So every line fell through to the
         em-dash fallback and the banner read "— — ...", which is a banner that
         cannot say which mother it means -- the exact failure it was built to
         fix. The fallback hid the mistake perfectly. */
      setStuck(rows.slice(0, 5).map((r: any) => ({
        localId: String(r?.localId || ''),
        name: String(r?.motherName || '—'),
        visitType: String(r?.visitType || ''),
        why: whyRefused(r),
        candidate: r?.syncCandidate?.memberId ? r.syncCandidate : null,
      })));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    read();
    // Cheap, and the number changes under her while the daemon uploads.
    const timer = setInterval(read, 15000);
    const onVisible = () => { if (document.visibilityState === 'visible') read(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', read);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', read);
    };
  }, [read]);

  if (!c || (c.waiting === 0 && c.rejected === 0)) return null;

  return (
    <div style={{ display: 'grid', gap: 7, marginBottom: 12 }}>
      {c.waiting > 0 && (
        <div style={{
          fontSize: 13, lineHeight: 1.5, borderRadius: 10, padding: '9px 12px',
          background: 'var(--surface-2, #FDF4F5)', border: '1px solid var(--line, #EEE0E3)',
          color: 'var(--ink-2, #6B4A54)',
        }}>
          {t(`${c.waiting} kunjungan menunggu sinyal. Tersimpan di perangkat ini.`,
             `${c.waiting} visit${c.waiting === 1 ? '' : 's'} waiting for a signal. Saved on this device.`)}
        </div>
      )}

      {c.rejected > 0 && (
        <div role="alert" style={{
          fontSize: 13, lineHeight: 1.5, borderRadius: 10, padding: '10px 12px',
          background: '#FDEAE8', border: '1px solid #B3261E', color: '#B3261E', fontWeight: 600,
        }}>
          {t(`${c.rejected} kunjungan DITOLAK server dan belum masuk ke catatan.`,
             `${c.rejected} visit${c.rejected === 1 ? '' : 's'} were REFUSED by the server and are not in the record.`)}
          {stuck.length > 0 && (
            <ul style={{ fontWeight: 400, margin: '6px 0 0', paddingLeft: 18 }}>
              {stuck.map((r, i) => (
                <li key={r.localId || i} style={{ marginBottom: 4 }}>
                  <strong style={{ fontWeight: 700 }}>{r.name}</strong>
                  {r.visitType && <span style={{ opacity: .85 }}>{` · ${r.visitType}`}</span>}
                  {r.why && <span style={{ opacity: .85 }}>{` — ${isEN ? r.why.en : r.why.id}`}</span>}
                  {/* ── A REFUSAL THAT IS REALLY A QUESTION ──────────────
                      The server matched her name to somebody already on the
                      register and will not link them silently: a shared given
                      name is how an injection reached a three year old's
                      record. It used to refuse outright, which was right about
                      the danger and wrong about what to do with it — she was
                      sent to find by hand a woman the register already had.

                      So it hands back who it found and she answers. She is the
                      one standing in front of the patient; the register is
                      not. A child is never offered here — the server refuses
                      those before they reach her. */}
                  {r.candidate && (
                    <div style={{ marginTop: 4, fontWeight: 400 }}>
                      <span>
                        {t(`Apakah ini dia? ${r.candidate.name}`,
                           `Is this her? ${r.candidate.name}`)}
                        {r.candidate.ageLabel ? `, ${r.candidate.ageLabel}` : ''}
                      </span>
                      <span style={{ whiteSpace: 'nowrap' }}>
                        {' '}
                        <button
                          onClick={async () => {
                            const ok = await confirmCandidate(r.localId);
                            setDiscarded(ok
                              ? t(`Dikirim ulang atas nama ${r.candidate!.name}.`,
                                  `Resent for ${r.candidate!.name}.`)
                              : t('Kunjungan itu sudah berubah di perangkat ini.',
                                  'That visit has changed on this device.'));
                            if (ok) await syncPendingVisits();
                            read();
                          }}
                          style={{
                            background: 'transparent', border: '1px solid #B3261E',
                            borderRadius: 7, padding: '2px 8px', minHeight: 32,
                            font: 'inherit', fontWeight: 700, cursor: 'pointer', color: '#B3261E',
                          }}
                        >
                          {t('Ya, ini dia', 'Yes, that is her')}
                        </button>
                        {' '}
                        <button
                          onClick={async () => {
                            await rejectCandidate(r.localId, t(
                              'Bukan orang yang sama. Buka ibunya dari daftar register lalu catat ulang, atau daftarkan dia lewat "Klien KB baru".',
                              'Not the same woman. Open her from the register and record it again, or register her through "New family planning client".',
                            ));
                            read();
                          }}
                          style={{
                            background: 'transparent', border: 'none', padding: '2px 6px',
                            font: 'inherit', cursor: 'pointer', color: '#B3261E',
                            textDecoration: 'underline',
                          }}
                        >
                          {t('Bukan', 'No')}
                        </button>
                      </span>
                    </div>
                  )}
                  {/* ── AND A WAY TO BE RID OF IT ────────────────────────
                      Some refusals are permanent by nature: the server will
                      say no to this visit for as long as it exists, because
                      of what the visit itself says. Re-recording it correctly
                      is the fix, and she can do that -- but before this there
                      was no way to clear the refused one afterwards. It sat
                      red on every screen, "Coba kirim lagi" could not shift
                      it, and the only escape was clearing site data, which
                      takes everything else queued with it. A warning that
                      cannot be cleared by doing the right thing stops being
                      read, and that is how the NEXT refusal gets ignored.

                      Two taps, never one, and the second says what goes. */}
                  {r.localId && (
                    <span style={{ whiteSpace: 'nowrap' }}>
                      {' '}
                      <button
                        onClick={async () => {
                          if (arming !== r.localId) { setArming(r.localId); return; }
                          setArming(null);
                          const gone = await discardRejectedVisit(r.localId);
                          setDiscarded(gone
                            ? t(`Kunjungan ${r.name} dibuang dari perangkat ini. Catat ulang kalau kunjungan itu memang terjadi.`,
                                `${r.name}'s visit was discarded from this device. Record it again if the visit did happen.`)
                            : t('Kunjungan itu sudah tidak ada di perangkat ini.',
                                'That visit is no longer on this device.'));
                          setRetryOutcome(null);
                          read();
                        }}
                        style={{
                          background: 'transparent', border: 'none', padding: '2px 4px',
                          font: 'inherit', fontWeight: 700, cursor: 'pointer',
                          color: '#B3261E', textDecoration: 'underline',
                        }}
                      >
                        {arming === r.localId
                          ? t('Yakin? Buang kunjungan ini', 'Sure? Discard this visit')
                          : t('Buang', 'Discard')}
                      </button>
                    </span>
                  )}
                </li>
              ))}
              {/* ── EIGHT REFUSED, FIVE NAMED, AND NOTHING SAYING SO ──────
                  The list is capped at five so the banner cannot swallow the
                  register, which is right -- but with no sign of the cap she
                  reads it as the complete list, ticks off the five, and three
                  mothers stay missing with nothing left pointing at them. */}
              {c.rejected > stuck.length && (
                <li style={{ marginBottom: 2, opacity: .85 }}>
                  {t(`+${c.rejected - stuck.length} lainnya`,
                     `+${c.rejected - stuck.length} more`)}
                </li>
              )}
            </ul>
          )}
          <div style={{ fontWeight: 400, marginTop: 6 }}>
            {t('Coba kirim lagi dulu — kadang penyebabnya sudah diperbaiki di server. Kalau masih ditolak, perbaiki yang disebut di atas lalu catat ulang kunjungan itu, atau hubungi koordinator Anda.',
               'Try sending again first — sometimes the cause has since been fixed on the server. If it is still refused, correct what is named above and record those visits again, or contact your coordinator.')}
          </div>
          {/* ── WHEN THE REASON FOR THE REFUSAL IS FIXED ────────────────────
              A refused visit is never retried automatically, and that is
              right while the refusal stands -- the server will just say no
              again. But a refusal can be FIXED at the other end: the server
              used to reject a blank gestational age and no longer does. Seven
              visits were stuck on a test device for exactly that reason, and
              with no way to ask again those records were lost for good even
              after the cause was gone.

              Safe to press at any time. A visit whose refusal still stands is
              refused again with the same message; nothing is deleted. */}
          <button
            onClick={async () => {
              setRetrying(true);
              setRetryOutcome(null);
              try {
                const tried = await retryRejectedVisits();
                await syncPendingVisits();
                /* Count again AFTER the sync. Anything still refused was refused a
                   second time for a reason that has not been fixed yet, and she needs
                   to be told that plainly rather than left looking at the same six. */
                const left = (await getRejectedVisits()).length;
                const through = Math.max(0, tried - left);
                setRetryOutcome(
                  tried === 0
                    ? t('Tidak ada yang perlu dikirim lagi.', 'Nothing left to resend.')
                    : left === 0
                      ? t(`${tried} kunjungan berhasil masuk catatan.`, `${tried} visits reached the record.`)
                      /* ── "NOT FIXED YET" PROMISES SOMETHING NOBODY OWES ──
                         This said the cause had not been fixed on the server
                         yet, which invites her to press again tomorrow. True
                         for a refusal somebody is working on; false and
                         misleading for the ordinary kind, where the server
                         will refuse this visit for as long as it exists
                         because of what the visit says. She pressed it for
                         twelve days on exactly that kind. So it now points at
                         the reason beside each name and at the two things
                         that actually end it. */
                      : through === 0
                        ? t(`${left} kunjungan masih ditolak. Baca alasannya di atas: perbaiki lalu catat ulang, atau buang kunjungan itu.`,
                            `${left} still refused. Read the reason above: correct it and record the visit again, or discard it.`)
                        : t(`${through} masuk catatan, ${left} masih ditolak.`, `${through} reached the record, ${left} still refused.`),
                );
              } finally {
                setRetrying(false);
                read();
              }
            }}
            disabled={retrying}
            style={{
              marginTop: 9, width: '100%', minHeight: 44, padding: '10px 12px',
              borderRadius: 9, cursor: retrying ? 'default' : 'pointer',
              background: 'transparent', color: '#B3261E', fontWeight: 700, fontSize: 13,
              border: '1px solid #B3261E',
            }}
          >
            {retrying
              ? t('Mencoba…', 'Trying…')
              : t('Coba kirim lagi', 'Try sending again')}
          </button>
          {retryOutcome && !retrying && (
            <p style={{ marginTop: 7, fontSize: 12.5, lineHeight: 1.5, color: '#8A5D06' }}>
              {retryOutcome}
            </p>
          )}
          {/* What a discard actually did, in the same place a retry reports
              itself. A record leaving the device silently is the one thing
              worse than it staying. */}
          {discarded && (
            <p style={{ marginTop: 7, fontSize: 12.5, lineHeight: 1.5, color: '#8A5D06' }}>
              {discarded}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ── WHY IT WAS REFUSED, WITHOUT GUESSING ────────────────────────────────────
   The old version tested /gestational_weeks/ against the server's message and
   printed "outside the accepted range" on every match. Two of the five visits
   stuck on the test device had no gestational age at ALL, which is a different
   problem with a different fix, and both were told the wrong one.

   So the VALUE decides the sentence, not the column name; the column name only
   says which field to talk about. Anything we do not recognise shows the
   server's own words rather than an invented explanation -- a coordinator can
   act on "violates check constraint", and cannot act on silence. */
function whyRefused(r: any): { id: string; en: string } | null {
  const err = String(r?.syncError ?? '').trim();
  if (!err) return null;

  if (/gestational_weeks/i.test(err)) {
    const gw = r?.gestationalWeeks;
    if (gw == null || gw === '') {
      return {
        id: 'usia kehamilan tidak diisi',
        en: 'gestational age was left empty',
      };
    }
    return {
      id: `usia kehamilan ${gw} minggu di luar batas yang diterima`,
      en: `a gestational age of ${gw} weeks is outside the accepted range`,
    };
  }

  /* ── A NUMBER TOO BIG FOR ITS COLUMN ─────────────────────────────────────
     PostgreSQL answers `numeric field overflow` (SQLSTATE 22003) and names NO
     column, so the rule at the top of this function has to work the other way
     round here: the VALUES decide which field to talk about, because the error
     cannot. Reported by TPMB Sehati on 16 Nov 2026 as three English words on a
     midwife's screen with nothing to act on.

     lib/plausibility.ts stops these at the form now. This stays for the visits
     already sitting rejected on a device — they were recorded before the guard
     existed and nothing else will ever explain them. */
  if (/numeric field overflow/i.test(err)) {
    const d = (r?.data ?? {}) as Record<string, unknown>;
    const num = (x: unknown) => {
      const v = Number(String(x ?? '').replace(',', '.'));
      return Number.isFinite(v) ? v : null;
    };
    const temp = num(d.temperatureC);
    const kg = num(d.babyWeightKg);
    const len = num(d.lengthCm);
    const head = num(d.headCircCm);

    if (temp !== null && (temp < 30 || temp > 45)) {
      return {
        id: `suhu ${temp}°C terlalu besar untuk disimpan — mungkin ${(temp / 10).toFixed(1)}`,
        en: `a temperature of ${temp}°C is too large to store — perhaps ${(temp / 10).toFixed(1)}`,
      };
    }
    if (kg !== null && (kg < 0.3 || kg > 10)) {
      return {
        id: `berat bayi ${kg} terlalu besar — isi dalam kilogram, bukan gram`,
        en: `a baby weight of ${kg} is too large — enter kilograms, not grams`,
      };
    }
    if (len !== null && (len < 20 || len > 70)) {
      return { id: `panjang ${len} cm terlalu besar untuk disimpan`,
               en: `a length of ${len} cm is too large to store` };
    }
    if (head !== null && (head < 20 || head > 60)) {
      return { id: `lingkar kepala ${head} cm terlalu besar untuk disimpan`,
               en: `a head circumference of ${head} cm is too large to store` };
    }
    /* Nothing on the form is out of range, so the cause is a field this build
       does not know about. Say that it is a number and that it is permanent —
       never invent which one. */
    return {
      id: 'ada angka yang terlalu besar untuk disimpan — periksa suhu dan berat',
      en: 'a number is too large to store — check the temperature and the weight',
    };
  }

  /* ── A PARENT ROW THAT IS NOT THERE ──────────────────────────────────────
     Added alongside sql/phase-49, which gives the older field tables the
     foreign keys the newer ones always had. That is the right fix — a visit
     attributable to no midwife and no NGO could be written before it — but it
     turns a silent bad write into a REFUSAL, and a refusal is something a
     midwife reads. Without this she would get
     "insert or update on table ... violates foreign key constraint
      sahai_pnc_visits_bidan_id_fkey", which is the same unreadable Postgres
     sentence the overflow used to produce.

     She cannot fix this one herself, and the message says so rather than
     sending her back to the form to look for a number that is not wrong. */
  if (/violates foreign key constraint/i.test(err)) {
    const who = /bidan_id/i.test(err)
      ? { id: 'akun bidan', en: "the midwife's account" }
      : /ngo_id/i.test(err)
        ? { id: 'organisasi', en: 'the organisation' }
        : /family_id|member_id/i.test(err)
          ? { id: 'data keluarga', en: 'the family record' }
          : null;
    return who
      ? { id: `${who.id} tidak dikenali server — hubungi koordinator Anda`,
          en: `${who.en} is not recognised by the server — contact your coordinator` }
      : { id: 'ada data yang tidak dikenali server — hubungi koordinator Anda',
          en: 'something here is not recognised by the server — contact your coordinator' };
  }

  /* ── A KB CONTACT WITH NO WOMAN ATTACHED TO IT ───────────────────────────
     A family-planning episode is keyed on a member id, so the server refuses
     one it cannot attach — and it was refusing with the token
     `kb_requires_member`, which is what this banner then printed, verbatim, on
     a midwife's screen. An injection contact sat refused on a device for
     twelve days in Dec 2026 for exactly that reason: the visit carried only a
     name, the server's match ladder fell to its name tier and landed on a
     young child who shared it, and the pregnancy gate refused the
     registration. None of that was on her screen, so the clinic read "DITOLAK
     server", drew its own conclusion about the age it could see, corrected a
     record in DOK — which that sync never reads — and pressed "Coba kirim
     lagi" for twelve days. (This repository is public: the case is in the
     private ticket and in the sahaibat-healthcare PR, not here.)

     BOTH SPELLINGS ARE MATCHED. The server now sends a sentence instead of the
     token, but every visit already sitting rejected on a device still carries
     the token in its syncError, and those are the ones this was written for:
     they get a readable explanation on the next render, with no resend and no
     app update able to reach them any other way.

     SHE IS NOT SENT BACK TO THE FORM. Nothing on it is wrong. What is missing
     is the LINK to a woman, and there are exactly two ways to supply it. */
  if (/kb_requires_member/i.test(err) || /belum tersambung ke ibu/i.test(err)) {
    return {
      id: 'belum tersambung ke ibu di register — buka ibunya dari daftar register lalu catat ulang, '
        + 'atau daftarkan dia lewat "Klien KB baru" dengan NIK, nomor HP, atau tanggal lahir',
      en: 'not attached to any woman on the register — open her from the register and record it again, '
        + 'or register her through "New family planning client" with a NIK, phone number or date of birth',
    };
  }

  // Not a constraint we have a sentence for. Show what the server said.
  const short = err.length > 120 ? `${err.slice(0, 117)}…` : err;
  return { id: short, en: short };
}
