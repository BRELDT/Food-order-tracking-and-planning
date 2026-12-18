function assertSubmissionNotDeleted_(s, submissionId) {
  const replayHash = fingerprint_(String(submissionId).toLowerCase());
  if (s.AUDITLOG.some(entry => {
    if (entry.Action !== "Rejected Request Deleted" || entry.EntityType !== "Referral") return false;
    try {
      const hashes = JSON.parse(entry.NewValue);
      return Array.isArray(hashes) && hashes.includes(replayHash);
    } catch (_) { return false; }
  })) fail_("IDEMPOTENCY", "This request was permanently deleted. Start a new submission.");
}
function submit_(p, adminEmail, recheck = admin_) {
  const canonical = canonicalSubmission_(p, Boolean(adminEmail)),
    submissionId = submissionId_(p.submissionId),
    hash = fingerprint_(canonical);
  return locked_((s) => {
    if (adminEmail) {
      if (recheck(s) !== adminEmail)
        fail_("AUTH", "Administrator identity changed.");
    }
    assertSubmissionNotDeleted_(s, submissionId);
    const prior = s.SUBMISSIONS.find((r) => r.SubmissionID === submissionId);
    if (prior) {
      if (prior.Fingerprint !== hash)
        fail_(
          "IDEMPOTENCY",
          "This submission ID was already used with different information.",
        );
      return savedSubmissionReceipt_(s, prior);
    }
    const e = byId_(s, "EVENTS", canonical.EventID);
    if (adminEmail) editable_(e);
    else if (!acceptsPublicReferrals_(e))
      fail_("CLOSED", "This event is no longer accepting requests.");
    const meals = canonical.recipients.reduce((n, r) => n + r.MealCount, 0),
      left = available_(s, e);
    if (meals > left)
      fail_(
        "CAPACITY",
        "Only " +
          left +
          " meals remain for this event. Please reduce the request before submitting.",
      );
    const referral = Object.assign(canonical.organization, {
      ReferralID: uuid_(),
      EventID: e.EventID,
      Status: "Pending",
      SubmittedAt: now_(),
      UpdatedAt: now_(),
      SubmittedByAdmin: Boolean(adminEmail),
      OriginalRequestedMeals: meals,
      OriginalRecipientCount: canonical.recipients.length,
      Version: 1,
    });
    s.REFERRALS.push(referral);
    canonical.recipients.forEach((r, i) =>
      s.RECIPIENTS.push(
        Object.assign(r, {
          RecipientID: uuid_(),
          ReferralID: referral.ReferralID,
          EventID: e.EventID,
          Status: "Pending",
          DuplicateFlag: false,
          RoutePosition: "",
          CreatedAt: now_(),
          UpdatedAt: now_(),
          Version: 1,
          AddressStatus: addressProofStatus_(
            r.Address,
            p.recipients[i].addressReceipt,
          ),
          VerifiedAt:
            addressProofStatus_(r.Address, p.recipients[i].addressReceipt) ===
            "Confirmed"
              ? now_()
              : "",
        }),
      ),
    );
    refreshDuplicates_(s, e.EventID);
    const receipt = {
      referralId: referral.ReferralID,
      eventName: e.EventName,
      meals,
      recipients: canonical.recipients.length,
      status: "Pending",
    };
    s.SUBMISSIONS.push({
      SubmissionID: submissionId,
      Fingerprint: hash,
      ReferralID: referral.ReferralID,
      Receipt: JSON.stringify(receipt),
      CreatedAt: now_(),
    });
    if (adminEmail)
      audit_(
        s,
        adminEmail,
        "Referral Created",
        "Referral",
        referral.ReferralID,
        null,
        { meals, recipients: canonical.recipients.length },
      );
    return receipt;
  });
}
const RECIPIENT_TRANSITIONS_ = Object.freeze({
  Pending: ["Approved", "Rejected"],
  Approved: ["Pending", "Rejected"],
  Rejected: ["Pending"],
});
function recipientRequest_(s, id) {
  const row = byId_(s, "RECIPIENTS", id_(id));
  const parent = byId_(s, "REFERRALS", row.ReferralID);
  if (parent.EventID !== row.EventID)
    fail_("INTEGRITY", "This recipient is not linked to the correct event.");
  return { row, parent, status: row.Status || parent.Status };
}
function recipientStatuses_(s, p, admin) {
  if (!["Pending", "Approved", "Rejected"].includes(p.status) ||
      !Array.isArray(p.recipients) || !p.recipients.length || p.recipients.length > 200)
    fail_("INVALID", "Select up to 200 recipients and a valid status.");
  const reason = p.status === "Rejected" ? text_(p.reason, "rejection reason", 500, false) : "";
  const seen = new Set();
  const requests = p.recipients.map((item) => {
    const request = recipientRequest_(s, item?.recipientId);
    const { row, status } = request;
    if (seen.has(row.RecipientID)) fail_("INVALID", "Select each recipient once.");
    seen.add(row.RecipientID);
    version_(row, item.version);
    request.event = byId_(s, "EVENTS", row.EventID);
    editable_(request.event);
    if (!RECIPIENT_TRANSITIONS_[status]?.includes(p.status))
      fail_("INVALID", "Some selected recipients cannot move to that status. Refresh and check the selection.");
    if (status === "Rejected" && request.event.Status === "Closed")
      fail_("READ_ONLY", "Reopen this closed event before restoring a request.");
    return request;
  });
  const needed = new Map();
  requests.forEach(({ row, status, event }) => {
    if (!reservedStatus_(status) && reservedStatus_(p.status))
      needed.set(event, (needed.get(event) || 0) + Number(row.MealCount));
  });
  for (const [event, meals] of needed)
    if (meals > available_(s, event))
      fail_("CAPACITY", "There are not enough meals available to restore the selected recipients.");
  const dirty = new Set();
  requests.forEach(({ row, status, event }) => {
    const old = { ...row, Status: status };
    row.Status = p.status;
    row.RejectionReason = reason;
    touch_(row);
    if (status === "Approved" || p.status === "Approved") dirty.add(event);
    audit_(s, admin, "Recipient " + (p.status === "Pending" ? "Returned to Pending" : p.status),
      "Recipient", row.RecipientID, old, row);
  });
  dirty.forEach(routeDirty_);
  return { updated: requests.length };
}
function editRecipient_(s, p, admin) {
  const { row, status } = recipientRequest_(s, p.recipientId);
  const e = byId_(s, "EVENTS", row.EventID);
  editable_(e);
  version_(row, p.version);
  const [input] = recipients_([p], true);
  if (reservedStatus_(status) && input.MealCount - Number(row.MealCount) > available_(s, e))
    fail_("CAPACITY", "There are not enough meals available for this edit.");
  const old = { ...row };
  if (row.Address !== input.Address) {
    row.AddressStatus = "Needs Review";
    row.VerifiedAt = "";
  }
  if (p.addressReceipt) {
    row.AddressStatus = addressProofStatus_(input.Address, p.addressReceipt);
    row.VerifiedAt = row.AddressStatus === "Confirmed" ? now_() : "";
  }
  Object.assign(row, input);
  touch_(row);
  // Name, address and delivery details also appear in the saved manifest.
  if (status === "Approved") routeDirty_(e);
  refreshDuplicates_(s, e.EventID);
  audit_(s, admin, "Recipient Edited", "Recipient", row.RecipientID, old, row);
  return { recipientId: row.RecipientID };
}
function deleteRejectedRecipient_(s, p, admin) {
  if (!recipientDeletionEnabled_())
    fail_("FORBIDDEN", "Permanent recipient deletion is disabled.");

  if (p.confirmation !== "DELETE")
    fail_("CONFIRM", "Type DELETE to confirm permanent deletion.");
  const { row, status } = recipientRequest_(s, p.recipientId);
  editable_(byId_(s, "EVENTS", row.EventID));
  version_(row, p.version);
  if (status !== "Rejected")
    fail_("INVALID", "Only rejected recipients can be permanently deleted.");
  s.RECIPIENTS.splice(s.RECIPIENTS.indexOf(row), 1);
  refreshDuplicates_(s, row.EventID);
  audit_(s, admin, "Recipient Permanently Deleted", "Recipient", row.RecipientID,
    { ...row, Status: status }, null);
  return { recipientId: row.RecipientID };
}

function recipientDeletionEnabled_() {
  return properties_().getProperty("MEALS_RECIPIENT_DELETION_ENABLED") === "true";
}

const ARCHIVE_COPY_ACTION_ = "Archived Recipients Copied";

function archiveCopyContext_(s, p) {
  const source = byId_(s, "EVENTS", id_(p.sourceEventId));
  const target = byId_(s, "EVENTS", id_(p.targetEventId));
  if (source.Archived !== true || source.EventID === target.EventID)
    fail_("INVALID", "Choose an archived source and a different destination event.");
  editable_(target);
  const approved = recipientRequests_(s, source.EventID).filter(request => request.status === "Approved");
  const existing = recipientRequests_(s, target.EventID).map(request => request.row);
  const copied = new Set();
  for (const entry of s.AUDITLOG) {
    if (entry.Action !== ARCHIVE_COPY_ACTION_) continue;
    const batch = JSON.parse(entry.NewValue);
    if (batch.sourceEventId === source.EventID && batch.targetEventId === target.EventID)
      batch.copies.forEach(copy => copied.add(copy.sourceRecipientId));
  }
  return { source, target, approved, existing, copied, available: available_(s, target) };
}

function archiveCopyMatch_(row, candidates, targetId) {
  // The normal duplicate matcher flags shared houses and fuzzy matches for review.
  // Block a normalized name and address match only within the same unit.
  const candidate = { ...row, EventID: targetId };
  const address = addressKey_(row.Address);
  const personName = value => String(value || "").normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
  const name = personName(row.RecipientName);
  const unit = duplicateUnit_(row.Address);
  const matches = candidates.filter(other => duplicateMatches_(candidate, other));
  if (name && address && matches.some(other =>
    personName(other.RecipientName) === name && addressKey_(other.Address) === address &&
    duplicateUnit_(other.Address) === unit))
    return "duplicate";
  return matches.length ? "possible" : "";
}

function archiveAddressReview_(row) {
  // These are the application's existing review decisions for the exact address
  // we copy. No provider data or expiring client receipt is part of the copy.
  return String(row.Address || "").trim() && addressReviewed_(row.AddressStatus)
    ? { status: row.AddressStatus, verifiedAt: row.VerifiedAt || "" }
    : { status: "Needs Review", verifiedAt: "" };
}

function archivedRecipients_(s, p) {
  const { target, approved, existing, copied, available } = archiveCopyContext_(s, p);
  return {
    available,
    limit: MEAL_LIMITS.recipients,
    recipients: approved.map(({ row, parent }) => ({
      recipientId: row.RecipientID,
      name: row.RecipientName,
      address: row.Address,
      phone: row.Phone,
      meals: Number(row.MealCount),
      dietaryRestrictions: row.DietaryRestrictions,
      deliveryInstructions: row.DeliveryInstructions,
      doorPreference: row.DoorPreference,
      organization: parent.OrganizationName,
      review: archiveAddressReview_(row),
      duplicate: copied.has(row.RecipientID) ? "copied" : archiveCopyMatch_(row, existing, target.EventID),
    })).sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address)),
  };
}

function archiveRecipientIds_(p) {
  if (!Array.isArray(p.recipientIds) || !p.recipientIds.length ||
      p.recipientIds.length > MEAL_LIMITS.recipients)
    fail_("INVALID", "Select between 1 and 100 archived recipients.");
  const ids = p.recipientIds.map(id_);
  if (new Set(ids).size !== ids.length)
    fail_("INVALID", "Each recipient may be selected only once.");
  return ids;
}

function archiveCopyPlan_(s, p) {
  const ids = archiveRecipientIds_(p);
  const { source, target, approved, existing, copied, available } = archiveCopyContext_(s, p);
  const byId = new Map(approved.map(request => [request.row.RecipientID, request]));
  const selected = [], skipped = [], warnings = [];
  let meals = 0;
  for (const id of ids) {
    const request = byId.get(id);
    if (!request) fail_("INVALID", "A selected recipient is unavailable. Reload the archived event.");
    const { row } = request;
    const match = archiveCopyMatch_(row, existing, target.EventID);
    if (copied.has(id) || match === "duplicate") {
      skipped.push({ recipientId: id, name: row.RecipientName, reason: copied.has(id) ? "copied" : "duplicate" });
      continue;
    }
    if (match === "possible") warnings.push({ recipientId: id, name: row.RecipientName });
    meals += integer_(row.MealCount, "meal count", 1, MEAL_LIMITS.meals);
    selected.push(request);
    existing.push({ ...row, EventID: target.EventID });
  }
  const versions = selected.map(({ row, parent }) => [row.RecipientID, row.Version, parent.Version]);
  const reviewToken = fingerprint_({
    sourceId: source.EventID, targetId: target.EventID, versions, meals, available, skipped, warnings,
  });
  return { source, target, selected, skipped, warnings, meals, available, reviewToken };
}

function archiveCopyPreview_(plan) {
  return {
    recipients: plan.selected.length, meals: plan.meals, available: plan.available,
    skipped: plan.skipped, warnings: plan.warnings, reviewToken: plan.reviewToken,
  };
}

function copyArchivedRecipients_(s, p, admin) {
  const batchId = submissionId_(p.batchId).toLowerCase();
  const fingerprint = fingerprint_({
    sourceId: id_(p.sourceEventId), targetId: id_(p.targetEventId), ids: archiveRecipientIds_(p),
  });
  const prior = s.AUDITLOG.find(entry => entry.Action === ARCHIVE_COPY_ACTION_ && entry.EntityID === batchId);
  if (prior) {
    const batch = JSON.parse(prior.NewValue);
    if (batch.fingerprint !== fingerprint)
      fail_("IDEMPOTENCY", "This copy request ID was already used with a different selection.");
    return batch.result;
  }
  const plan = archiveCopyPlan_(s, p);
  if (plan.meals > plan.available)
    fail_("CAPACITY", "Only " + plan.available + " meals remain. Adjust your selection and review the batch again.");
  if (p.reviewToken !== plan.reviewToken)
    fail_("CONFLICT", "The archived selection or destination changed. Review the batch again.");
  const result = {
    eventId: plan.target.EventID, recipientsCopied: plan.selected.length, mealsReserved: plan.meals,
    skipped: plan.skipped.map(({ recipientId, reason }) => ({ recipientId, reason })), unsuccessful: 0,
  };
  if (!plan.selected.length) return result;

  const now = now_(), copies = [], referrals = new Map();
  for (const { row, parent } of plan.selected) {
    let referral = referrals.get(parent.ReferralID);
    if (!referral) {
      referral = {
        ReferralID: uuid_(), EventID: plan.target.EventID,
        OrganizationName: parent.OrganizationName, OrganizationKey: parent.OrganizationKey,
        OrganizationEmail: parent.OrganizationEmail, OrganizationPhone: parent.OrganizationPhone,
        Status: "Pending", SubmittedAt: now, UpdatedAt: now, SubmittedByAdmin: true,
        OriginalRequestedMeals: 0, OriginalRecipientCount: 0, Version: 1,
      };
      referrals.set(parent.ReferralID, referral);
      s.REFERRALS.push(referral);
    }
    referral.OriginalRequestedMeals += Number(row.MealCount);
    referral.OriginalRecipientCount++;
    const review = archiveAddressReview_(row);
    const recipientId = uuid_();
    s.RECIPIENTS.push({
      RecipientID: recipientId, ReferralID: referral.ReferralID, EventID: plan.target.EventID,
      RecipientName: row.RecipientName, Address: row.Address, NormalizedAddress: addressKey_(row.Address),
      Phone: row.Phone, MealCount: Number(row.MealCount), DietaryRestrictions: row.DietaryRestrictions,
      DeliveryInstructions: row.DeliveryInstructions, DoorPreference: row.DoorPreference, Notes: "",
      Status: "Pending", RejectionReason: "", DuplicateFlag: false, RoutePosition: "",
      CreatedAt: now, UpdatedAt: now, Version: 1, AddressStatus: review.status, VerifiedAt: review.verifiedAt,
    });
    copies.push({ sourceRecipientId: row.RecipientID, recipientId,
      referralId: referral.ReferralID, review });
  }
  refreshDuplicates_(s, plan.target.EventID);
  audit_(s, admin, ARCHIVE_COPY_ACTION_, "Archive Copy", batchId, null, {
    sourceEventId: plan.source.EventID, targetEventId: plan.target.EventID, copies, fingerprint, result,
  });
  return result;
}
