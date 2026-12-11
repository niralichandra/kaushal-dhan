import { Link } from "react-router-dom";
import type { Listing } from "../api/types";
import { Avatar, Ksc, Stars } from "./ui";

export function ListingCard({ listing, showStatus = false }: { listing: Listing; showStatus?: boolean }) {
  return (
    <Link to={`/listings/${listing.id}`} className="card card-link">
      <article className="listing-card">
        <div className="row-between">
          <span className="chip" style={{ cursor: "inherit" }}>{listing.categoryName}</span>
          {showStatus && listing.status !== "ACTIVE" && <span className="badge badge-neutral">{listing.status === "PAUSED" ? "Paused" : "Archived"}</span>}
        </div>
        <h3 className="title">{listing.title}</h3>
        <p className="desc">{listing.description}</p>
        <div className="row small" style={{ gap: 8 }}>
          <Avatar name={listing.providerName} size={24} />
          <span>{listing.providerName}</span>
        </div>
        <div className="foot">
          <Stars value={listing.ratingAverage} count={listing.ratingCount} />
          <div style={{ textAlign: "right" }}>
            <Ksc amount={listing.priceKsc} />
            <div className="small muted">{listing.deliveryDays} day{listing.deliveryDays === 1 ? "" : "s"}</div>
          </div>
        </div>
      </article>
    </Link>
  );
}
