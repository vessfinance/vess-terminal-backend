// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

struct Market {
    address loanToken;
    address collateralToken;
    address oracle;
    address irm;
    uint256 lltv;
}

interface Morpho {
    function position(bytes32, address) external view returns (uint256, uint128, uint128);
    function withdrawCollateral(Market calldata, uint256, address, address) external;
    function repay(Market calldata, uint256, uint256, address, bytes calldata) external;
}

interface Pool {
    function withdraw(address, uint256, address) external returns (uint256);
    function repay(address, uint256, uint256, address) external;
}

interface Token {
    function balanceOf(address) external view returns (uint256);
    function transferFrom(address, address, uint256) external returns (bool);
}

// A single wallet can unwind a single market once. No admin, upgrade or delegated calls.
contract Repay {
    address constant ROUTER = 0x6131B5fae19EA4f9D964eAc0408E4408b66337b5;
    bytes32 private permission;

    struct Terms {
        address owner;
        address lender;
        Market market;
        address receipt; // zero for Morpho
        address liability;
        uint256 deadline;
        bool all;
        bool close;
    }
    struct Leg {
        uint256 sell;
        uint256 minimum;
        bytes swap;
    }

    constructor(bytes32 commitment) {
        permission = commitment;
    }

    function run(Terms calldata t, Leg[] calldata legs) external {
        require(msg.sender == t.owner && block.timestamp <= t.deadline && legs.length > 0);
        require(keccak256(abi.encode(t)) == permission);
        delete permission;
        Market calldata m = t.market;
        bool morpho = t.receipt == address(0);
        bytes32 id = keccak256(abi.encode(m));
        for (uint256 i; i < legs.length; i++) {
            Leg calldata leg = legs[i];
            bool finalPayment = t.all && i == legs.length - 1;
            if (morpho) {
                Morpho(t.lender).withdrawCollateral(m, leg.sell, t.owner, address(this));
            } else {
                // Allow for rounding on aToken transfers. Return any spare wei to the owner.
                pull(t, leg.sell + 3);
            }
            uint256 beforeSwap = balance(m.loanToken);
            approve(m.collateralToken, ROUTER, leg.sell);
            require(bytes4(leg.swap[:4]) == 0xe21fd0e9);
            (bool ok,) = ROUTER.call(leg.swap);
            require(ok && leg.minimum > 0 && balance(m.loanToken) >= beforeSwap + leg.minimum);
            approve(m.loanToken, t.lender, leg.minimum);
            if (morpho) {
                (,uint256 shares,) = Morpho(t.lender).position(id, t.owner);
                Morpho(t.lender).repay(m, finalPayment ? 0 : leg.minimum, finalPayment ? shares : 0, t.owner, "");
            } else {
                Pool(t.lender).repay(m.loanToken, leg.minimum, 2, t.owner);
            }
        }
        if (t.all || t.close) {
            if (morpho) {
                (,uint256 debt,uint256 left) = Morpho(t.lender).position(id, t.owner);
                require(debt == 0);
                if (t.close && left != 0) Morpho(t.lender).withdrawCollateral(m, left, t.owner, t.owner);
            } else {
                require(Token(t.liability).balanceOf(t.owner) == 0);
                if (t.close) pull(t, Token(t.receipt).balanceOf(t.owner));
            }
        }
        refund(m.loanToken, t.owner);
        refund(m.collateralToken, t.owner);
    }

    function pull(Terms calldata t, uint256 amount) private {
        require(Token(t.receipt).transferFrom(t.owner, address(this), amount));
        Pool(t.lender).withdraw(t.market.collateralToken, type(uint256).max, address(this));
    }

    function balance(address token) private view returns (uint256) {
        return Token(token).balanceOf(address(this));
    }

    function approve(address token, address spender, uint256 amount) private {
        tokenCall(token, abi.encodeWithSignature("approve(address,uint256)", spender, amount));
    }

    function refund(address token, address owner) private {
        uint256 amount = balance(token);
        if (amount != 0) tokenCall(token, abi.encodeWithSignature("transfer(address,uint256)", owner, amount));
    }

    // USDT on Ethereum does not return a boolean.
    function tokenCall(address token, bytes memory data) private {
        (bool ok, bytes memory result) = token.call(data);
        require(ok && (result.length == 0 || abi.decode(result, (bool))));
    }
}
