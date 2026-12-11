import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";

const id = (label: string) => ethers.keccak256(ethers.toUtf8Bytes(label));
const ALICE = id("kaushal:user:alice");
const BOB = id("kaushal:user:bob");
const CAP = 10_000n;
const KIND_STARTER = 1;
const KIND_ADMIN = 2;

async function deployFixture() {
  const [admin, operator, arbiter, stranger] = await ethers.getSigners();

  const ledger = await ethers.deployContract("KaushalCreditLedger", [admin.address, CAP]);
  const escrow = await ethers.deployContract("TaskEscrow", [admin.address, await ledger.getAddress()]);

  await ledger.grantRole(await ledger.ISSUER_ROLE(), operator.address);
  await ledger.grantRole(await ledger.OPERATOR_ROLE(), await escrow.getAddress());
  await escrow.grantRole(await escrow.OPERATOR_ROLE(), operator.address);
  await escrow.grantRole(await escrow.ARBITER_ROLE(), arbiter.address);

  return { ledger, escrow, admin, operator, arbiter, stranger };
}

async function fundedFixture() {
  const f = await deployFixture();
  await f.ledger.connect(f.operator).issue(ALICE, 500, KIND_STARTER, id("starter:alice"));
  return f;
}

describe("KaushalCreditLedger", () => {
  describe("issuance", () => {
    it("lets an issuer issue credits and emits an event", async () => {
      const { ledger, operator } = await loadFixture(deployFixture);
      await expect(ledger.connect(operator).issue(ALICE, 100, KIND_STARTER, id("r1")))
        .to.emit(ledger, "CreditsIssued")
        .withArgs(ALICE, 100, KIND_STARTER, id("r1"));
      expect(await ledger.balanceOf(ALICE)).to.equal(100);
      expect(await ledger.totalIssued()).to.equal(100);
    });

    it("rejects issuance from accounts without ISSUER_ROLE", async () => {
      const { ledger, stranger, admin } = await loadFixture(deployFixture);
      await expect(ledger.connect(stranger).issue(ALICE, 100, KIND_STARTER, id("r1")))
        .to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
      // even the admin must hold ISSUER_ROLE explicitly
      await expect(ledger.connect(admin).issue(ALICE, 100, KIND_STARTER, id("r1")))
        .to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
    });

    it("rejects reused references (duplicate submission)", async () => {
      const { ledger, operator } = await loadFixture(deployFixture);
      await ledger.connect(operator).issue(ALICE, 100, KIND_STARTER, id("r1"));
      await expect(ledger.connect(operator).issue(ALICE, 100, KIND_STARTER, id("r1")))
        .to.be.revertedWithCustomError(ledger, "ReferenceAlreadyUsed");
      expect(await ledger.balanceOf(ALICE)).to.equal(100);
    });

    it("enforces the issuance cap", async () => {
      const { ledger, operator } = await loadFixture(deployFixture);
      await ledger.connect(operator).issue(ALICE, CAP - 10n, KIND_ADMIN, id("r1"));
      await expect(ledger.connect(operator).issue(BOB, 11, KIND_ADMIN, id("r2")))
        .to.be.revertedWithCustomError(ledger, "IssuanceCapExceeded")
        .withArgs(11, 10);
    });

    it("rejects zero amounts, zero accounts and unknown kinds", async () => {
      const { ledger, operator } = await loadFixture(deployFixture);
      await expect(ledger.connect(operator).issue(ALICE, 0, KIND_STARTER, id("a")))
        .to.be.revertedWithCustomError(ledger, "ZeroAmount");
      await expect(ledger.connect(operator).issue(ethers.ZeroHash, 1, KIND_STARTER, id("b")))
        .to.be.revertedWithCustomError(ledger, "ZeroAccount");
      await expect(ledger.connect(operator).issue(ALICE, 1, 9, id("c")))
        .to.be.revertedWithCustomError(ledger, "InvalidKind");
    });

    it("only lets the admin change the cap, and never below what was issued", async () => {
      const { ledger, operator, admin, stranger } = await loadFixture(deployFixture);
      await ledger.connect(operator).issue(ALICE, 100, KIND_STARTER, id("r1"));
      await expect(ledger.connect(stranger).setIssuanceCap(1))
        .to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
      await expect(ledger.connect(admin).setIssuanceCap(99))
        .to.be.revertedWithCustomError(ledger, "CapBelowIssued");
      await expect(ledger.connect(admin).setIssuanceCap(20_000))
        .to.emit(ledger, "IssuanceCapChanged").withArgs(CAP, 20_000);
    });

    it("blocks issuance while paused", async () => {
      const { ledger, operator, admin } = await loadFixture(deployFixture);
      await ledger.connect(admin).pause();
      await expect(ledger.connect(operator).issue(ALICE, 1, KIND_STARTER, id("r1")))
        .to.be.revertedWithCustomError(ledger, "EnforcedPause");
      await ledger.connect(admin).unpause();
      await ledger.connect(operator).issue(ALICE, 1, KIND_STARTER, id("r1"));
    });
  });

  describe("transfers", () => {
    it("does not expose any user-callable transfer", async () => {
      const { ledger } = await loadFixture(deployFixture);
      const fns = ledger.interface.fragments
        .filter((f) => f.type === "function")
        .map((f) => (f as { name: string }).name);
      expect(fns).to.not.include("transfer");
      expect(fns).to.not.include("transferFrom");
      expect(fns).to.not.include("approve");
    });

    it("rejects direct moves from accounts without OPERATOR_ROLE", async () => {
      const { ledger, operator, stranger } = await loadFixture(fundedFixture);
      // the backend operator is an issuer, not a ledger operator: only the escrow contract may move
      await expect(ledger.connect(operator).move(ALICE, BOB, 10, id("m1")))
        .to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
      await expect(ledger.connect(stranger).move(ALICE, BOB, 10, id("m1")))
        .to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
    });

    it("moves credits for an operator and rejects insufficient balances", async () => {
      const { ledger, admin } = await loadFixture(fundedFixture);
      await ledger.connect(admin).grantRole(await ledger.OPERATOR_ROLE(), admin.address);
      await expect(ledger.connect(admin).move(ALICE, BOB, 200, id("m1")))
        .to.emit(ledger, "CreditsMoved").withArgs(ALICE, BOB, 200, id("m1"));
      expect(await ledger.balanceOf(ALICE)).to.equal(300);
      expect(await ledger.balanceOf(BOB)).to.equal(200);
      await expect(ledger.connect(admin).move(ALICE, BOB, 301, id("m2")))
        .to.be.revertedWithCustomError(ledger, "InsufficientBalance")
        .withArgs(ALICE, 300, 301);
      await expect(ledger.connect(admin).move(ALICE, ALICE, 1, id("m3")))
        .to.be.revertedWithCustomError(ledger, "SameAccount");
    });
  });
});

describe("TaskEscrow", () => {
  const TASK = id("task-1");

  it("creates an escrow, reserving the client's credits", async () => {
    const { ledger, escrow, operator } = await loadFixture(fundedFixture);
    await expect(escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100))
      .to.emit(escrow, "EscrowCreated").withArgs(TASK, ALICE, BOB, 100);
    expect(await ledger.balanceOf(ALICE)).to.equal(400);
    expect(await ledger.balanceOf(await escrow.ESCROW_ACCOUNT())).to.equal(100);
    const e = await escrow.getEscrow(TASK);
    expect(e.status).to.equal(1); // Held
    expect(e.amount).to.equal(100);
  });

  it("rejects escrow creation with insufficient balance", async () => {
    const { escrow, ledger, operator } = await loadFixture(fundedFixture);
    await expect(escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 501))
      .to.be.revertedWithCustomError(ledger, "InsufficientBalance");
    expect((await escrow.getEscrow(TASK)).status).to.equal(0); // rolled back
  });

  it("rejects duplicate escrows, self-dealing and zero amounts", async () => {
    const { escrow, operator } = await loadFixture(fundedFixture);
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await expect(escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100))
      .to.be.revertedWithCustomError(escrow, "EscrowExists");
    await expect(escrow.connect(operator).createEscrow(id("t2"), ALICE, ALICE, 100))
      .to.be.revertedWithCustomError(escrow, "InvalidParties");
    await expect(escrow.connect(operator).createEscrow(id("t3"), ALICE, BOB, 0))
      .to.be.revertedWithCustomError(escrow, "ZeroAmount");
  });

  it("rejects the escrow pool account as a party (would make release impossible)", async () => {
    const { escrow, operator } = await loadFixture(fundedFixture);
    const POOL = await escrow.ESCROW_ACCOUNT();
    await expect(escrow.connect(operator).createEscrow(TASK, ALICE, POOL, 100))
      .to.be.revertedWithCustomError(escrow, "InvalidParties");
    await expect(escrow.connect(operator).createEscrow(TASK, POOL, BOB, 100))
      .to.be.revertedWithCustomError(escrow, "InvalidParties");
  });

  it("cannot move escrowed credits while the ledger is paused", async () => {
    const { ledger, escrow, admin, operator } = await loadFixture(fundedFixture);
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await ledger.connect(admin).pause();
    await expect(escrow.connect(operator).release(TASK))
      .to.be.revertedWithCustomError(ledger, "EnforcedPause");
    expect((await escrow.getEscrow(TASK)).status).to.equal(1); // still Held
    await ledger.connect(admin).unpause();
    await escrow.connect(operator).release(TASK);
    expect(await ledger.balanceOf(BOB)).to.equal(100);
  });

  it("releases to the provider exactly once", async () => {
    const { ledger, escrow, operator } = await loadFixture(fundedFixture);
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await expect(escrow.connect(operator).release(TASK))
      .to.emit(escrow, "EscrowReleased").withArgs(TASK, BOB, 100, false);
    expect(await ledger.balanceOf(BOB)).to.equal(100);
    await expect(escrow.connect(operator).release(TASK))
      .to.be.revertedWithCustomError(escrow, "EscrowNotHeld");
    await expect(escrow.connect(operator).refund(TASK))
      .to.be.revertedWithCustomError(escrow, "EscrowNotHeld");
    expect(await ledger.balanceOf(BOB)).to.equal(100);
  });

  it("refunds the client exactly once", async () => {
    const { ledger, escrow, operator } = await loadFixture(fundedFixture);
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await expect(escrow.connect(operator).refund(TASK))
      .to.emit(escrow, "EscrowRefunded").withArgs(TASK, ALICE, 100, false);
    expect(await ledger.balanceOf(ALICE)).to.equal(500);
    await expect(escrow.connect(operator).refund(TASK))
      .to.be.revertedWithCustomError(escrow, "EscrowNotHeld");
  });

  it("cannot release or refund an escrow that does not exist", async () => {
    const { escrow, operator } = await loadFixture(fundedFixture);
    await expect(escrow.connect(operator).release(TASK))
      .to.be.revertedWithCustomError(escrow, "EscrowNotHeld");
  });

  it("rejects unauthorized escrow calls", async () => {
    const { escrow, operator, stranger, arbiter } = await loadFixture(fundedFixture);
    await expect(escrow.connect(stranger).createEscrow(TASK, ALICE, BOB, 100))
      .to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await expect(escrow.connect(stranger).release(TASK))
      .to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.connect(arbiter).release(TASK))
      .to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.connect(operator).resolveDispute(TASK, true))
      .to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
  });

  it("lets the arbiter resolve disputes either way", async () => {
    const { ledger, escrow, operator, arbiter } = await loadFixture(fundedFixture);
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await expect(escrow.connect(arbiter).resolveDispute(TASK, true))
      .to.emit(escrow, "EscrowReleased").withArgs(TASK, BOB, 100, true);
    await expect(escrow.connect(arbiter).resolveDispute(TASK, false))
      .to.be.revertedWithCustomError(escrow, "EscrowNotHeld");

    const T2 = id("task-2");
    await escrow.connect(operator).createEscrow(T2, ALICE, BOB, 50);
    await expect(escrow.connect(arbiter).resolveDispute(T2, false))
      .to.emit(escrow, "EscrowRefunded").withArgs(T2, ALICE, 50, true);
    expect(await ledger.balanceOf(ALICE)).to.equal(400);
    expect(await ledger.balanceOf(BOB)).to.equal(100);
  });

  it("keeps total balances equal to total issued", async () => {
    const { ledger, escrow, operator } = await loadFixture(fundedFixture);
    await escrow.connect(operator).createEscrow(TASK, ALICE, BOB, 100);
    await escrow.connect(operator).createEscrow(id("t2"), ALICE, BOB, 100);
    await escrow.connect(operator).release(TASK);
    const sum =
      (await ledger.balanceOf(ALICE)) +
      (await ledger.balanceOf(BOB)) +
      (await ledger.balanceOf(await escrow.ESCROW_ACCOUNT()));
    expect(sum).to.equal(await ledger.totalIssued());
  });
});
