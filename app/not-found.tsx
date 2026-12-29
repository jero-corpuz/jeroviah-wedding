import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "404 — Stage Not Found | Jero & Viah vs. The World",
  description: "This arcade stage does not exist. Return to Jero & Viah's wedding quest!",
};

export default function NotFound() {
  return (
    <main className="not-found-cabinet">
      <div className="sf1-top-score-bar not-found-layer">
        <div>
          <span style={{ color: "#ef4444" }}>1UP</span> &nbsp;000404
        </div>
        <div>
          <span style={{ color: "#facc15" }}>STAGE</span> &nbsp;???
        </div>
        <div>
          <span style={{ color: "#38bdf8" }}>2UP</span> &nbsp;000000
        </div>
      </div>

      <div className="not-found-center not-found-layer">
        <div className="not-found-kicker">
          🕹️ ERROR 404 • WARP ZONE GLITCH 🕹️
        </div>

        <div className="sf1-brush-logo-wrap not-found-logo">
          <div className="sf1-brush-line1">GAME OVER</div>
          <div className="sf1-brush-line2">STAGE 404</div>
        </div>

        <div className="not-found-card">
          <h1 className="not-found-heading">STAGE NOT FOUND</h1>
          <p className="not-found-copy">
            Looks like you wandered off the Baguio map — Jero, Viah, and the 3
            pups aren&apos;t on this stage.
          </p>
        </div>

        <div className="sf1-push-start blink not-found-continue">
          CONTINUE? INSERT COIN TO RETURN
        </div>

        <Link href="/" className="arcade-btn btn-gold not-found-home-btn">
          ◀ RETURN TO TITLE SCREEN
        </Link>
      </div>

      <div className="sf1-bottom-bar not-found-layer">
        <span className="sf1-capcom-copy">© JERO &amp; VIAH 2027</span>
        <span className="not-found-hint">FEB 12, 2027 • BAGUIO CITY</span>
        <span className="sf1-credit-txt">
          CREDIT &nbsp;<span className="sf1-credit-num">0</span>
        </span>
      </div>
    </main>
  );
}
