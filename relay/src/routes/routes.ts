import { Request, Response, Router } from "express";
import routeMD from "./middleware";
import Status from "./service/status";
import { routePath } from "./path";
import filterCorsMD from "./middleware/header/filterCorsMD";
import ShareLink from "./service/shareLink";
import ShareCreate from "./service/shareCreate";
import ShareRead from "./service/shareRead";
import ShareUpdate from "./service/shareUpdate";
import ShareStop from "./service/shareStop";
import ShareLeave from "./service/shareLeave";
import ShareMembers from "./service/shareMembers";
import ShareSweep from "./service/shareSweep";


export default () => {
    const route = Router();

    route
        .options(routePath.status, filterCorsMD)
        .get(routePath.status, (req: Request, res: Response) => {
            return new Status(req, res).execute();
        });

    route.get(routePath.shareLink, (req: Request, res: Response) => {
        return new ShareLink(req, res).execute();
    });

    route
        .options(routePath.shareCreate, filterCorsMD)
        .post(routePath.shareCreate, routeMD.shareCreateMD, (req: Request, res: Response) => {
            return new ShareCreate(req, res).execute();
        });

    route
        .options(routePath.shareRead, filterCorsMD)
        .post(routePath.shareRead, routeMD.shareReadMD, (req: Request, res: Response) => {
            return new ShareRead(req, res).execute();
        });

    route
        .options(routePath.shareUpdate, filterCorsMD)
        .post(routePath.shareUpdate, routeMD.shareUpdateMD, (req: Request, res: Response) => {
            return new ShareUpdate(req, res).execute();
        });

    route
        .options(routePath.shareStop, filterCorsMD)
        .post(routePath.shareStop, routeMD.shareStopMD, (req: Request, res: Response) => {
            return new ShareStop(req, res).execute();
        });

    route
        .options(routePath.shareLeave, filterCorsMD)
        .post(routePath.shareLeave, routeMD.shareLeaveMD, (req: Request, res: Response) => {
            return new ShareLeave(req, res).execute();
        });

    route
        .options(routePath.shareMembers, filterCorsMD)
        .post(routePath.shareMembers, routeMD.shareMembersMD, (req: Request, res: Response) => {
            return new ShareMembers(req, res).execute();
        });

    route.post(routePath.shareSweep, routeMD.shareSweepMD, (req: Request, res: Response) => {
        return new ShareSweep(req, res).execute();
    });

    return route;
};
